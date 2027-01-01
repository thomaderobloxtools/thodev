import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';

const ROOT = process.cwd();
const PORT = Number(process.env.EDITOR_UI_TEST_PORT || 4179);
const HOST = '127.0.0.1';
const ORIGIN = `http://${HOST}:${PORT}`;

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
};

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify(body));
}

const rawLinkRequests = [];
const activeRawLinks = () => rawLinkRequests.filter(item => !item.deleted);
const rawLinkQuotaSnapshot = () => ({
  limit: 20,
  used: rawLinkRequests.length,
  remaining: Math.max(0, 20 - rawLinkRequests.length),
  resetAt: null,
  history: {
    limit: 100,
    used: activeRawLinks().length,
    remaining: Math.max(0, 100 - activeRawLinks().length)
  }
});

const server = createServer(async (request, response) => {
  const url = new URL(request.url || '/', ORIGIN);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/api/health') {
    sendJson(response, 200, { ok: true, maxSourceBytes: 20 * 1024 * 1024 });
    return;
  }
  if (pathname === '/auth/session') {
    const unauthenticated = (request.headers.cookie || '').includes('thodev-test-unauth=1');
    sendJson(response, 200, {
      authenticated: !unauthenticated,
      loginEnabled: true,
      user: unauthenticated ? null : { username: 'Editor UI Test', globalName: 'Editor UI Test' }
    });
    return;
  }
  if (pathname === '/api/paste-link/quota' && request.method === 'GET') {
    const hash = url.searchParams.get('hash');
    if (hash) {
      const duplicate = activeRawLinks().slice().reverse().find(item =>
        createHash('sha256').update(item.content, 'utf8').digest('hex') === hash
      );
      sendJson(response, 200, {
        duplicate: duplicate ? { title: duplicate.title, url: duplicate.url, createdAt: duplicate.createdAt } : null
      });
      return;
    }
    if (url.searchParams.get('history') === '1') {
      sendJson(response, 200, {
        items: activeRawLinks().slice().reverse().map(item => ({
          pasteId: item.pasteId,
          title: item.title,
          url: item.url,
          createdAt: item.createdAt
        })),
        quota: rawLinkQuotaSnapshot()
      });
      return;
    }
    sendJson(response, 200, {
      ...rawLinkQuotaSnapshot()
    });
    return;
  }
  if (pathname === '/api/paste-link/create' && request.method === 'POST') {
    let content = '';
    for await (const chunk of request) content += chunk;
    assert.equal(request.headers['x-turnstile-token'], undefined, 'Raw-link creation must not call Cloudflare Turnstile.');
    const hash = createHash('sha256').update(content, 'utf8').digest('hex');
    const previous = activeRawLinks().slice().reverse().find(item => item.hash === hash);
    if (previous && request.headers['x-allow-duplicate'] !== 'true') {
      sendJson(response, 409, {
        error: 'A raw link already exists for this exact output.',
        code: 'duplicate_output',
        previous: { title: previous.title, url: previous.url, createdAt: previous.createdAt }
      });
      return;
    }
    const count = rawLinkRequests.length + 1;
    const pasteId = 'UiTestRaw' + String(count).padStart(3, '0');
    const item = {
      title: decodeURIComponent(String(request.headers['x-paste-title'] || '')),
      content,
      hash,
      pasteId,
      url: 'https://pastefy.app/' + pasteId + '/raw',
      createdAt: Date.now(),
      deleted: false
    };
    rawLinkRequests.push(item);
    sendJson(response, 201, {
      ok: true,
      url: item.url,
      pasteId,
      quota: rawLinkQuotaSnapshot()
    });
    return;
  }

  if (pathname === '/api/paste-link/delete' && request.method === 'POST') {
    assert.equal(request.headers['x-turnstile-token'], undefined, 'Link deletion must not call Cloudflare Turnstile.');
    let body = '';
    for await (const chunk of request) body += chunk;
    const payload = JSON.parse(body || '{}');
    const targets = payload.all === true ? activeRawLinks() :
      activeRawLinks().filter(item => item.pasteId === String(payload.pasteId || ''));
    targets.forEach(item => { item.deleted = true; });
    sendJson(response, 200, { ok: true, deleted: targets.length, failed: 0, quota: rawLinkQuotaSnapshot() });
    return;
  }

  if (pathname === '/api/obfuscate' && request.method === 'POST') {
    assert.equal(request.headers['x-turnstile-token'], undefined, 'Obfuscation must use backend validation without Cloudflare Turnstile.');
    let body = '';
    for await (const chunk of request) body += chunk;
    let payload = {};
    try { payload = JSON.parse(body); } catch {}
    const output = '-- UI smoke-test output\nprint("obfuscation flow works")';
    const events = [
      'event: queued\ndata: {"position":1}',
      'event: progress\ndata: {"progress":80,"stage":"UI test"}',
      `event: result\ndata: ${JSON.stringify({
        output,
        processingMs: 12,
        sourceBytes: Buffer.byteLength(String(payload.source || '')),
        outputBytes: Buffer.byteLength(output)
      })}`
    ];
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive'
    });
    response.end(events.join('\n\n') + '\n\n');
    return;
  }

  const relative = pathname === '/' || pathname === ''
    ? 'index.html'
    : pathname === '/editor' || pathname === '/editor/'
      ? 'editor/index.html'
      : pathname === '/privacy' || pathname === '/privacy/'
        ? 'privacy/index.html'
        : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(ROOT, relative);
  if (!filePath.startsWith(ROOT + path.sep)) {
    response.writeHead(403);
    response.end('Forbidden');
    return;
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('Not a file');
    const content = await readFile(filePath);
    response.writeHead(200, {
      'Content-Type': mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    response.end(content);
  } catch {
    try {
      const page = await readFile(path.join(ROOT, '404.html'));
      response.writeHead(404, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      response.end(page);
    } catch {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not found');
    }
  }
});

function expectNoPageErrors(errors, label) {
  assert.deepEqual(errors, [], `${label}: uncaught browser errors\n${errors.join('\n')}`);
}

async function mapMonacoPackage(context) {
  const monacoPrefix = '/npm/monaco-editor@0.52.2/min/';
  await context.route('https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    const relative = pathname.split(monacoPrefix)[1] || '';
    const base = path.resolve(ROOT, 'node_modules/monaco-editor/min');
    const target = path.resolve(base, relative);
    if (!target.startsWith(base + path.sep)) {
      await route.abort();
      return;
    }
    try {
      await stat(target);
      await route.fulfill({ path: target });
    } catch {
      await route.continue();
    }
  });

  const luaPrefix = '/npm/omnilua@0.7.6/';
  await context.route('https://cdn.jsdelivr.net/npm/omnilua@0.7.6/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    const relative = pathname.split(luaPrefix)[1] || '';
    const base = path.resolve(ROOT, 'node_modules/omnilua');
    const target = path.resolve(base, relative);
    if (!target.startsWith(base + path.sep)) {
      await route.abort();
      return;
    }
    try {
      await stat(target);
      await route.fulfill({ path: target });
    } catch {
      await route.continue();
    }
  });
}


async function runNotFoundFlow(browser) {
  const page = await browser.newPage();
  const response = await page.goto(ORIGIN + '/abcxyz', { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 404, 'Unknown paths should return HTTP 404.');
  assert.equal(new URL(page.url()).pathname, '/abcxyz', 'The original unknown path must remain unchanged.');
  assert.equal(await page.locator('h1').innerText(), "This page doesn't exist.");
  assert.equal(await page.locator('a[href="/"]').innerText(), 'Back Home');
  assert.equal(await page.locator('a[href="/editor/"]').innerText(), 'Editor');
  await page.locator('a[href="/editor/"]').click();
  assert.equal(new URL(page.url()).pathname, '/editor/');
  await page.close();

  const homePage = await browser.newPage();
  const homeResponse = await homePage.goto(ORIGIN + '/another-missing-page', { waitUntil: 'domcontentloaded' });
  assert.equal(homeResponse?.status(), 404);
  await homePage.locator('a[href="/"]').click();
  assert.equal(new URL(homePage.url()).pathname, '/');
  await homePage.close();
}

async function runLandingAuthFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  await context.addCookies([{ name: 'thodev-test-unauth', value: '1', domain: HOST, path: '/' }]);
  const errors = [];
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.stack || error.message));
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#auth-controls')?.dataset.authReady === 'true');
  await page.locator('.start-button').click();
  await page.waitForFunction(() => {
    const notice = document.querySelector('#start-feedback');
    return notice && !notice.hidden && notice.textContent.includes('Sign in with Discord');
  });
  assert.equal(page.url(), ORIGIN + '/', 'unauthenticated Started Free must keep the clean home URL');
  assert.equal(await page.locator('#login-modal').isVisible(), true, 'Started Free should open the shared Discord login modal after showing the red notice');
  await page.locator('.login-close').click();
  await page.locator('[data-auth-login]').click();
  assert.equal(await page.locator('#login-modal').isVisible(), true, 'Login button should still open the login modal');
  await page.locator('.login-close').click();
  assert.equal(await page.locator('#login-modal').isVisible(), false, 'login modal should close normally');
  await page.goto(ORIGIN + '/privacy', { waitUntil: 'domcontentloaded' });
  assert.match(await page.locator('h1').innerText(), /Privacy Policy/);
  assert.ok((await page.locator('body').innerText()).includes('Storage in your browser'));
  await page.goto(ORIGIN + '/editor/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#auth-controls')?.dataset.authReady === 'true');
  assert.equal(page.url(), ORIGIN + '/editor/', 'Unauthenticated editor navigation must retain the requested URL');
  assert.equal(await page.locator('#login-modal').isVisible(), true, 'Direct editor navigation should open the same login modal');
  await page.locator('.login-close').click();
  await page.locator('[data-auth-login]').click();
  assert.equal(await page.locator('#login-modal').isVisible(), true, 'The editor header login button should reopen the shared modal');
  await page.locator('.login-close').click();
  assert.deepEqual(errors, [], 'home, privacy and unauthenticated editor routes must not produce page errors');
  await context.close();
}


async function seedWorkspace(context, record) {
  const page = await context.newPage();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(value => new Promise((resolve, reject) => {
    const request = indexedDB.open('thodev-obf-workspace', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('sessions')) request.result.createObjectStore('sessions');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('sessions', 'readwrite');
      transaction.objectStore('sessions').put(value, 'current');
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    };
  }), record);
  await page.close();
}

async function runWorkspaceRestoreFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.route('https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/**', route => route.abort());
  const savedSource = 'print("saved workspace source")';
  await seedWorkspace(context, {
    files: [{ id: 'saved-file-1', name: 'Saved.lua', source: savedSource }],
    activeId: 'saved-file-1',
    savedAt: Date.now()
  });
  await context.addInitScript(() => {
    window.__tdevFallbackValues = [];
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
      ...descriptor,
      set(value) {
        if (this.id === 'editor-fallback') window.__tdevFallbackValues.push(String(value));
        return descriptor.set.call(this, value);
      }
    });
  });
  const page = await context.newPage();
  await page.goto(ORIGIN + '/editor/', { waitUntil: 'domcontentloaded' });
  const fallback = page.locator('#editor-fallback');
  await page.waitForFunction(expected => {
    const editor = document.querySelector('#editor-fallback');
    return editor && editor.value === expected;
  }, savedSource, { timeout: 5000 });
  assert.equal(await fallback.inputValue(), savedSource, 'Saved workspace source should replace the empty initial editor.');
  const restoredValues = await page.evaluate(() => window.__tdevFallbackValues || []);
  assert.ok(!restoredValues.some(value => value.includes('Basic example for testing')), 'A saved workspace must never briefly receive the starter sample.');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(expected => document.querySelector('#editor-fallback')?.value === expected, savedSource, { timeout: 5000 });
  assert.equal(await fallback.inputValue(), savedSource, 'Saved source should restore after refresh.');
  const reloadedValues = await page.evaluate(() => window.__tdevFallbackValues || []);
  assert.ok(!reloadedValues.some(value => value.includes('Basic example for testing')), 'A saved workspace must not briefly display the starter sample after refresh.');
  await context.close();
}


async function runDeletePersistsFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.route('https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/**', route => route.abort());
  const page = await context.newPage();
  await page.goto(ORIGIN + '/editor/', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelector('#editor-fallback')?.value.includes('Basic example for testing'));
  const fallback = page.locator('#editor-fallback');
  assert.notEqual(await fallback.inputValue(), '', 'A first-time workspace should receive its starter sample.');
  const firstTab = page.locator('.file-tab').first();
  await firstTab.click({ button: 'right' });
  await page.locator('#delete-file-button').click();
  await page.waitForFunction(() => document.querySelector('#empty-state')?.hidden === false);
  await page.waitForFunction(() => new Promise(resolve => {
    const request = indexedDB.open('thodev-obf-workspace', 1);
    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('sessions', 'readonly');
      const read = transaction.objectStore('sessions').get('current');
      read.onsuccess = () => {
        const empty = Array.isArray(read.result?.files) && read.result.files.length === 0;
        db.close();
        resolve(empty);
      };
      read.onerror = () => { db.close(); resolve(false); };
    };
  }), null, { timeout: 5000 });
  assert.equal(await fallback.inputValue(), '', 'Deleting the starter file should clear the active editor.');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  assert.equal(await fallback.inputValue(), '', 'A deleted starter file must not reappear after refresh.');
  assert.equal(await page.locator('#empty-state').isVisible(), true, 'The deleted workspace should remain empty.');
  await context.close();
}

async function runEmptyWorkspacePersistenceFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.route('https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/**', route => route.abort());
  await seedWorkspace(context, { files: [], activeId: null, savedAt: Date.now() });
  const page = await context.newPage();
  await page.goto(ORIGIN + '/editor/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#editor-fallback').inputValue(), '', 'An intentionally empty workspace must not receive the default sample.');
  assert.equal(await page.locator('#empty-state').isVisible(), true, 'Empty workspace should show the empty state.');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#editor-fallback').inputValue(), '', 'An empty workspace must remain empty after refresh.');
  assert.equal(await page.locator('#empty-state').isVisible(), true, 'Empty workspace should remain in the empty state after refresh.');
  await context.close();
}

async function runFallbackFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  const pageErrors = [];
  context.on('page', page => page.on('pageerror', error => {
    pageErrors.push(error.stack || error.message);
    process.stderr.write('[pageerror] ' + (error.stack || error.message) + '\\n');
  }));
  await context.route(
    'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/**',
    route => route.abort()
  );
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => {} }
    });
  });

  const page = await context.newPage();
  await page.goto(`${ORIGIN}/editor/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => {
    const editor = document.querySelector('#editor-fallback');
    return editor && !editor.hidden && editor.value.includes('Basic example for testing');
  });

  expectNoPageErrors(pageErrors, 'editor startup before any interaction');
  const fallback = page.locator('#editor-fallback');
  const defaultSample = await fallback.inputValue();
  assert.ok(!defaultSample.includes('function Stream:__call'), 'Default sample should not include the __call example.');
  assert.ok(!defaultSample.includes('-- Gọi đối tượng như một hàm qua __call'), 'Default sample should not include the removed __call comment.');
  assert.ok(defaultSample.includes('coroutine.yield(table.concat(pipeline.buffer, " "))'), 'Default sample should still produce its completed pipeline text.');
  const fallbackState = await fallback.evaluate(element => ({
    hidden: element.hidden,
    readOnly: element.readOnly
  }));
  assert.equal(fallbackState.hidden, false, 'Fallback textarea is not visible.');
  assert.equal(fallbackState.readOnly, false, 'Fallback textarea should be editable in Input mode.');
  await fallback.fill('');
  assert.equal(await page.locator('#obfuscate-button').isDisabled(), true, 'Obfuscate should stay disabled for an empty source.');
  assert.equal(await page.locator('#obfuscate-button').evaluate(element => getComputedStyle(element).cursor), 'default', 'Disabled Obfuscate must not show the operating-system wait cursor.');
  await fallback.focus();
  await page.keyboard.type('(');
  const pairedValue = await fallback.inputValue();
  assert.equal(pairedValue, '()', 'Fallback auto-pair did not insert a closing parenthesis.');

  for (const name of ['file', 'tools', 'reset']) {
    await page.locator(`[data-menu-trigger="${name}"]`).click();
    assert.equal(await page.locator(`#menu-${name}`).isVisible(), true, `${name} menu did not open`);
    await page.locator(`[data-menu-trigger="${name}"]`).click();
  }
  const beforeCancelReset = await fallback.inputValue();
  await page.locator('[data-menu-trigger="reset"]').click();
  await page.locator('[data-action="reset-file"]').click();
  assert.equal(await page.locator('#reset-confirm-modal').isVisible(), true);
  assert.equal(await fallback.inputValue(), beforeCancelReset);
  await page.locator('#reset-confirm-cancel').click();
  assert.equal(await fallback.inputValue(), beforeCancelReset, 'Cancel leaves the source unchanged.');

  await page.locator('[data-menu-trigger="file"]').click();
  await page.locator('[data-action="name-file"]').click();
  assert.equal(await page.locator('#rename-modal').isVisible(), true, 'Name File should open the filename dialog');
  assert.equal(await page.locator('#rename-title').innerText(), 'Name file');
  assert.equal(await page.locator('#rename-extension').inputValue(), '.lua', 'Name File should default to .lua');
  assert.ok(await page.locator('#rename-extension option[value=".txt"]').count());
  assert.ok(await page.locator('#rename-extension option[value=".luau"]').count());
  assert.equal(await page.locator('#rename-input').getAttribute('readonly'), '');
  assert.equal(await page.locator('#rename-input').inputValue(), 'Untitled');
  await page.locator('#rename-extension-trigger').click();
  await page.locator('[data-rename-extension=".luau"]').click();
  assert.equal(await page.locator('#rename-extension').inputValue(), '.luau');
  assert.equal(await page.locator('#rename-extension-current').innerText(), '.luau');
  await page.locator('#rename-modal .dialog-confirm').click();
  await page.waitForFunction(() => document.querySelector('#workspace-title')?.textContent === 'Untitled.luau', null, { timeout: 5000 });
  assert.equal(await page.locator('#workspace-title').innerText(), 'Untitled.luau');
  assert.ok((await page.locator('#open-file-input').getAttribute('accept')).includes('.txt'));

  await page.locator('#open-file-input').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('print("txt input")')
  });
  await page.waitForFunction(() => document.querySelector('#workspace-title')?.textContent === 'notes.txt');
  await page.locator('[data-menu-trigger="file"]').click();
  await page.locator('[data-action="name-file"]').click();
  assert.equal(await page.locator('#rename-extension').inputValue(), '.txt',
    'Name File should keep the uploaded .txt extension by default.');
  await page.locator('#rename-modal .dialog-confirm').click();
  assert.equal(await page.locator('#workspace-title').innerText(), 'notes.txt',
    'Saving Name File without changing the extension must not append .lua.');

  await page.locator('[data-menu-trigger="file"]').click();
  await page.locator('[data-action="name-file"]').click();
  await page.locator('#rename-extension-trigger').click();
  await page.locator('[data-rename-extension=".lua"]').click();
  await page.locator('#rename-modal .dialog-confirm').click();
  await page.waitForFunction(() => document.querySelector('#workspace-title')?.textContent === 'notes.lua', null, { timeout: 5000 });
  assert.equal(await page.locator('#workspace-title').innerText(), 'notes.lua',
    'Explicitly choosing .lua must replace .txt rather than create a double extension.');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#workspace-title')?.textContent === 'notes.lua', null, { timeout: 5000 });
  assert.equal(await page.locator('#editor-fallback').inputValue(), 'print("txt input")',
    'Renamed file name and source should both persist after refresh.');
  await page.locator('.file-tab').filter({ hasText: 'Untitled.luau' }).click();


  await page.locator('[data-syntax-trigger]').click();
  assert.equal(await page.locator('#syntax-picker-menu').isVisible(), true);
  await page.locator('[data-syntax-option="5.4"]').click();
  assert.equal(await page.locator('#syntax-mode').inputValue(), '5.4');
  assert.equal(await page.locator('#syntax-mode-current').innerText(), 'Lua 5.4');

  await page.locator('#sidebar-toggle').click();
  assert.equal(await page.locator('.app-layout').evaluate(node => node.classList.contains('sidebar-collapsed')), true);
  await page.locator('#sidebar-toggle').click();
  assert.equal(await page.locator('.app-layout').evaluate(node => node.classList.contains('sidebar-collapsed')), false);

  await fallback.fill('print("flow test")');
  await page.locator('#output-tab').click();
  assert.equal(await page.locator('#output-placeholder').isVisible(), true);
  await page.locator('#input-tab').click();
  assert.equal(await fallback.isVisible(), true);
  assert.equal(await fallback.inputValue(), 'print("flow test")');
  await page.locator('[data-menu-trigger="reset"]').click();
  await page.locator('[data-action="reset-file"]').click();
  assert.equal(await page.locator('#reset-confirm-modal').isVisible(), true);
  await page.locator('#reset-confirm-accept').click();
  await page.waitForFunction(() => document.querySelector('#editor-fallback')?.value === '');
  await fallback.fill('print("flow test")');
  await page.locator('#obfuscate-button').click();
  await page.waitForFunction(() => document.querySelector('#output-actions')?.hidden === false);
  assert.match(await fallback.inputValue(), /UI smoke-test output/);
  const outputDownloadPromise = page.waitForEvent('download');
  await page.locator('#download-output').click();
  const outputDownload = await outputDownloadPromise;
  assert.equal(outputDownload.suggestedFilename(), 'Untitled.luau', 'Obfuscated output download must keep the original filename and extension.');
  assert.equal(await page.locator('#raw-link-count').innerText(), '20/20');
  await page.setViewportSize({ width: 360, height: 800 });
  const quotaLayout = await page.evaluate(() => {
    const panel = document.querySelector('.raw-link-panel').getBoundingClientRect();
    const stats = document.querySelector('#output-stats').getBoundingClientRect();
    const button = document.querySelector('#generate-raw-link').getBoundingClientRect();
    const pill = document.querySelector('#raw-link-count').getBoundingClientRect();
    const history = document.querySelector('#raw-link-history-button').getBoundingClientRect();
    return {
      panelWidth: panel.width,
      statsWidth: stats.width,
      pillInsideButton: pill.left >= button.left && pill.right <= button.right,
      buttonBeforeHistory: button.right <= history.left,
      panelInsideSidebar: panel.right <= stats.right
    };
  });
  assert.ok(quotaLayout.panelWidth >= quotaLayout.statsWidth * 0.9, 'Raw-link action row spans the full mobile output-details width.');
  assert.equal(quotaLayout.pillInsideButton, true, 'The x/20 counter remains inside the Generate button on mobile.');
  assert.equal(quotaLayout.buttonBeforeHistory, true, 'The Generate button stays beside the history button without overlap.');
  assert.equal(quotaLayout.panelInsideSidebar, true, 'The raw-link panel does not overflow the sidebar.');
  for (const width of [320, 457, 760]) {
    await page.setViewportSize({ width, height: 900 });
    const geometry = await page.evaluate(() => {
      const panel = document.querySelector('.raw-link-panel').getBoundingClientRect();
      const sidebar = document.querySelector('.sidebar').getBoundingClientRect();
      const workspace = document.querySelector('.workspace').getBoundingClientRect();
      const button = document.querySelector('#generate-raw-link').getBoundingClientRect();
      const history = document.querySelector('#raw-link-history-button').getBoundingClientRect();
      return { inside: panel.left >= sidebar.left - 1 && panel.right <= sidebar.right + 1,
        aboveEditor: panel.bottom <= workspace.top + 1, buttons: button.right <= history.left + 1 };
    });
    assert.equal(geometry.inside, true, 'Raw-link panel fits at ' + width + 'px: ' + JSON.stringify(geometry));
    assert.equal(geometry.aboveEditor, true, 'Raw-link panel does not overlap the editor at ' + width + 'px: ' + JSON.stringify(geometry));
    assert.equal(geometry.buttons, true, 'Generate/history buttons do not overlap at ' + width + 'px: ' + JSON.stringify(geometry));
  }
  await page.locator('#output-tab').click();
  const mobileOutputScroll = await page.evaluate(() => {
    const stats = document.querySelector('#output-stats');
    for (let index = 0; index < 24; index += 1) {
      const row = document.createElement('div');
      row.className = 'stat-row';
      row.dataset.scrollProbe = 'true';
      row.innerHTML = '<span>Additional output metadata</span><strong>Test value</strong>';
      stats.appendChild(row);
    }
    const style = getComputedStyle(stats);
    const result = {
      overflowY: style.overflowY,
      maxHeight: style.maxHeight,
      scrollbarWidth: style.scrollbarWidth,
      clientHeight: stats.clientHeight,
      scrollHeight: stats.scrollHeight
    };
    stats.scrollTop = stats.scrollHeight;
    result.scrollTop = stats.scrollTop;
    stats.querySelectorAll('[data-scroll-probe]').forEach(row => row.remove());
    return result;
  });
  assert.equal(mobileOutputScroll.overflowY, 'auto', 'Mobile Output Details should support touch scrolling.');
  assert.notEqual(mobileOutputScroll.maxHeight, 'none', 'Mobile Output Details should have a bounded height.');
  assert.equal(mobileOutputScroll.scrollbarWidth, 'none', 'The mobile scrollbar should be fully hidden.');
  assert.ok(mobileOutputScroll.clientHeight > 0 && mobileOutputScroll.scrollHeight > mobileOutputScroll.clientHeight,
    'Mobile Output Details should scroll instead of pushing the editor downward. ' + JSON.stringify(mobileOutputScroll));
  assert.ok(mobileOutputScroll.scrollTop > 0, 'Mobile Output Details should respond to a downward scroll.');

  await page.setViewportSize({ width: 1360, height: 900 });
  const desktopOutputScroll = await page.evaluate(() => {
    const stats = document.querySelector('#output-stats');
    for (let index = 0; index < 40; index += 1) {
      const row = document.createElement('div');
      row.className = 'stat-row';
      row.dataset.scrollProbe = 'true';
      row.innerHTML = '<span>Additional output metadata</span><strong>Test value</strong>';
      stats.appendChild(row);
    }
    const style = getComputedStyle(stats);
    const result = {
      overflowY: style.overflowY,
      minHeight: style.minHeight,
      scrollbarWidth: style.scrollbarWidth,
      clientHeight: stats.clientHeight,
      scrollHeight: stats.scrollHeight
    };
    stats.scrollTop = stats.scrollHeight;
    result.scrollTop = stats.scrollTop;
    stats.querySelectorAll('[data-scroll-probe]').forEach(row => row.remove());
    return result;
  });
  assert.equal(desktopOutputScroll.overflowY, 'auto', 'Desktop Output Details should respond to the mouse wheel.');
  assert.equal(desktopOutputScroll.minHeight, '0px', 'Desktop Output Details should be allowed to shrink inside the sidebar.');
  assert.equal(desktopOutputScroll.scrollbarWidth, 'none', 'The desktop Output scrollbar should be fully hidden.');
  assert.ok(desktopOutputScroll.clientHeight > 0 && desktopOutputScroll.scrollHeight > desktopOutputScroll.clientHeight,
    'Desktop Output Details should scroll inside the sidebar. ' + JSON.stringify(desktopOutputScroll));
  assert.ok(desktopOutputScroll.scrollTop > 0, 'Desktop Output Details should respond to downward scrolling.');

  assert.equal(await page.locator('#generate-raw-link').isDisabled(), false);
  await page.locator('#generate-raw-link').click();
  await page.waitForFunction(() => document.querySelector('#raw-link-loader-choice-overlay')?.hidden === false);
  assert.equal(await page.locator('.verification-overlay').count(), 0,
    'Obfuscate and raw-link dialogs must not contain CAPTCHA UI.');
  assert.equal(await page.locator('script[src*="challenges.cloudflare.com"]').count(), 0,
    'The editor must not load the Cloudflare Turnstile client.');
  await page.locator('#raw-link-loader-continue').click();
  await page.waitForFunction(() => document.querySelector('#raw-link-result')?.hidden === false);
  assert.equal(await page.locator('#raw-link-title').innerText(), 'Raw link created');
  assert.equal(await page.locator('#raw-link-url').inputValue(), 'https://pastefy.app/UiTestRaw001/raw');
  assert.equal(await page.locator('#raw-link-loader-result').isVisible(), true);
  assert.equal(await page.locator('#raw-link-loader-code').inputValue(),
    'loadstring(game:HttpGet("https://pastefy.app/UiTestRaw001/raw"))()');
  await page.locator('#copy-raw-link-loader').click();
  await page.waitForFunction(() => {
    const status = document.querySelector('#raw-link-loader-copy-status');
    return status?.classList.contains('visible') && status.textContent.trim() === 'Loader copied';
  }, null, { timeout: 3000 });
  const loaderFeedbackPlacement = await page.evaluate(() => {
    const status = document.querySelector('#raw-link-loader-copy-status');
    const loaderRow = document.querySelector('#raw-link-loader-result .raw-link-url-row');
    const rawStatus = document.querySelector('#raw-link-copy-status');
    return {
      belowLoader: status.getBoundingClientRect().top >= loaderRow.getBoundingClientRect().bottom,
      insideLoaderFeedback: status.parentElement?.classList.contains('raw-link-loader-copy-feedback'),
      rawLinkStatusUnchanged: !rawStatus.textContent.trim() && !rawStatus.classList.contains('visible')
    };
  });
  assert.equal(loaderFeedbackPlacement.belowLoader, true, 'Loader copied feedback must appear underneath the loadstring field.');
  assert.equal(loaderFeedbackPlacement.insideLoaderFeedback, true, 'Loader feedback must use its own separate container.');
  assert.equal(loaderFeedbackPlacement.rawLinkStatusUnchanged, true, 'Copying the loader must not show feedback beside the Pastefy URL.');
  const openLinkDetails = await page.locator('#open-raw-link').evaluate(node => {
    const chevron = node.querySelector('.open-raw-link-chevron');
    const icon = chevron?.querySelector('svg');
    return {
      label: node.querySelector('span:first-child')?.textContent.trim(),
      chevronPath: icon?.querySelector('path')?.getAttribute('d'),
      chevronBox: chevron?.getBoundingClientRect().width,
      unexpectedIcons: [...node.querySelectorAll('svg')].some(svg => !svg.closest('.open-raw-link-chevron'))
    };
  });
  assert.equal(openLinkDetails.label, 'Open raw link');
  assert.equal(openLinkDetails.chevronPath, 'm6 3 5 5-5 5');
  assert.equal(openLinkDetails.unexpectedIcons, false, 'Open raw link should use a compact chevron, not a diagonal external-link icon.');
  assert.ok(openLinkDetails.chevronBox >= 20 && openLinkDetails.chevronBox <= 24, 'The chevron should sit inside a compact 22px round button.');
  assert.equal(await page.locator('#raw-link-count').innerText(), '19/20');
  assert.equal(rawLinkRequests.length, 1);
  assert.equal(rawLinkRequests[0].content, '-- UI smoke-test output\nprint("obfuscation flow works")');
  assert.equal(rawLinkRequests[0].title, 'Untitled.luau');
  await page.locator('#copy-raw-link').click();
  assert.equal(await page.locator('#raw-link-url').inputValue(), 'https://pastefy.app/UiTestRaw001/raw');
  await page.waitForFunction(() => {
    const status = document.querySelector('#raw-link-copy-status');
    return status?.classList.contains('visible') && status.textContent.trim() === 'Copied';
  }, null, { timeout: 3000 });
  await page.waitForFunction(() => !document.querySelector('#raw-link-copy-status')?.classList.contains('visible'), null, { timeout: 4000 });
  await page.locator('#raw-link-close').click();

  await page.locator('#raw-link-history-button').click();
  await page.waitForFunction(() => document.querySelector('#raw-link-history-overlay')?.hidden === false);
  await page.waitForFunction(() => document.querySelectorAll('.raw-link-history-item').length === 1);
  assert.equal(await page.locator('.raw-link-history-open').first().getAttribute('href'), 'https://pastefy.app/UiTestRaw001/raw');
  assert.equal(await page.locator('.raw-link-history-open').first().innerText(), 'Open');
  assert.equal(await page.locator('.raw-link-history-url').first().innerText(), 'https://pastefy.app/UiTestRaw001/raw');
  await page.locator('.raw-link-history-copy').first().click();
  await page.waitForFunction(() => document.querySelector('.raw-link-history-copy')?.dataset.copied === 'true');
  await page.locator('#raw-link-history-close').click();

  await page.locator('#generate-raw-link').click();
  await page.waitForFunction(() => document.querySelector('#raw-link-duplicate-overlay')?.hidden === false);
  assert.equal(await page.locator('#raw-link-duplicate-url').inputValue(), 'https://pastefy.app/UiTestRaw001/raw');
  await page.locator('#raw-link-duplicate-confirm').click();
  await page.waitForFunction(() => document.querySelector('#raw-link-url')?.value === 'https://pastefy.app/UiTestRaw002/raw');
  assert.equal(await page.locator('#raw-link-loader-choice-overlay').isVisible(), false,
    'Duplicate-output creation skips the optional loader prompt.');
  assert.equal(await page.locator('#raw-link-loader-result').isVisible(), false);
  assert.equal(await page.locator('#raw-link-url').inputValue(), 'https://pastefy.app/UiTestRaw002/raw');
  assert.equal(await page.locator('#raw-link-count').innerText(), '18/20');
  assert.equal(rawLinkRequests.length, 2);
  assert.equal(await page.locator('#open-raw-link').getAttribute('href'), 'https://pastefy.app/UiTestRaw002/raw');
  assert.equal(await page.locator('.open-raw-link-chevron svg path').getAttribute('d'), 'm6 3 5 5-5 5');
  await page.locator('#raw-link-close').click();
  assert.equal(await page.locator('#raw-link-overlay').isVisible(), false);

  await page.locator('#raw-link-history-button').click();
  await page.waitForFunction(() => document.querySelectorAll('.raw-link-history-delete').length === 2);
  assert.equal(await page.locator('#raw-link-history-delete-all').isDisabled(), false);
  await page.locator('.raw-link-history-delete').first().click();
  assert.equal(await page.locator('#raw-link-delete-overlay').isVisible(), true);
  assert.equal(await page.locator('#raw-link-delete-title').innerText(), 'Delete this raw link?');
  await page.locator('#raw-link-delete-confirm').click();
  await page.waitForFunction(() => document.querySelectorAll('.raw-link-history-item').length === 1);
  assert.equal(await page.locator('#raw-link-history-count').innerText(), '1/100 saved links');

  await page.locator('#raw-link-history-delete-all').click();
  assert.equal(await page.locator('#raw-link-delete-overlay').isVisible(), true);
  assert.equal(await page.locator('#raw-link-delete-title').innerText(), 'Delete all raw links?');
  await page.locator('#raw-link-delete-confirm').click();
  await page.waitForFunction(() => document.querySelector('.raw-link-history-empty')?.textContent.includes('will appear here'));
  assert.equal(await page.locator('#raw-link-history-count').innerText(), 'No saved links yet');
  assert.equal(await page.locator('#raw-link-count').innerText(), '18/20', 'Deleting raw links must not refund daily creation quota.');
  await page.locator('#raw-link-history-close').click();

  await page.locator('#compiler-output').click();
  await page.locator('#compiler-runtime-trigger').click();
  await page.locator('[data-compiler-runtime-option="luau"]').click();
  assert.equal(await page.locator('#compiler-runtime').inputValue(), 'luau');
  await page.locator('#compiler-runtime-trigger').click();
  await page.locator('[data-compiler-runtime-option="5.4"]').click();
  assert.equal(await page.locator('#compiler-runtime').inputValue(), '5.4');
  await page.locator('.compiler-close').click();
  await page.locator('#input-tab').click();
  assert.equal(await fallback.inputValue(), 'print("flow test")');

  await page.locator('[data-diagnostic-toggle="warning"]').click();
  await page.locator('[data-diagnostic-toggle="error"]').click();
  await page.locator('[data-menu-trigger="tools"]').click();
  await page.locator('[data-action="toggle-wrap"]').click();
  await page.locator('#sidebar-toggle').click();
  await page.waitForTimeout(30);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const syntax = document.querySelector('#syntax-mode');
    const warning = document.querySelector('[data-diagnostic-toggle="warning"]');
    const error = document.querySelector('[data-diagnostic-toggle="error"]');
    const wrap = document.querySelector('#word-wrap-check');
    const sidebar = document.querySelector('#sidebar-toggle');
    return syntax?.value === '5.4' &&
      warning?.getAttribute('aria-pressed') === 'false' &&
      error?.getAttribute('aria-pressed') === 'false' &&
      wrap?.classList.contains('active') &&
      sidebar?.dataset.collapsed === 'true';
  }, null, { timeout: 5000 });
  expectNoPageErrors(pageErrors, 'fallback flow and saved preferences');
  await context.close();
}

async function runAutoSaveFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.route('https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/**', route => route.abort());
  const page = await context.newPage();
  await page.goto(ORIGIN + '/editor/', { waitUntil: 'networkidle' });
  const fallback = page.locator('#editor-fallback');
  await page.waitForFunction(() => {
    const editor = document.querySelector('#editor-fallback');
    return editor && !editor.hidden && editor.value.includes('Basic example for testing');
  });
  await page.locator('[data-menu-trigger="file"]').click();
  await page.locator('[data-action="toggle-auto-save"]').click();
  assert.equal(await page.locator('#auto-save-check').getAttribute('class'), 'menu-check active',
    'Auto Save File should show the enabled check mark.');
  assert.equal(await page.locator('[data-action="toggle-auto-save"]').getAttribute('aria-pressed'), 'true');

  const invalidSource = 'local = invalid syntax';
  await fallback.fill(invalidSource);
  await page.waitForTimeout(1500);
  const savedRecord = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('thodev-obf-workspace', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('sessions', 'readonly');
      const read = transaction.objectStore('sessions').get('current');
      read.onsuccess = () => {
        const result = read.result;
        db.close();
        resolve(result);
      };
      read.onerror = () => reject(read.error);
    };
  }));
  assert.equal(savedRecord.autoSaveEnabled, true, 'Auto Save File preference must persist in IndexedDB.');
  const savedFile = savedRecord.files.find(file => file.name === 'Untitled.lua');
  assert.equal(savedFile?.source, invalidSource, 'Auto Save must persist source even when syntax is invalid.');
  assert.equal(Object.prototype.hasOwnProperty.call(savedFile || {}, 'output'), false,
    'Auto Save must store input source only, never generated output.');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#editor-fallback')?.value === 'local = invalid syntax');
  await page.locator('[data-menu-trigger="file"]').click();
  assert.equal(await page.locator('#auto-save-check').getAttribute('class'), 'menu-check active',
    'Auto Save File should remain enabled after refresh.');
  await page.locator('[data-action="toggle-auto-save"]').click();
  assert.equal(await page.locator('#auto-save-check').getAttribute('class'), 'menu-check',
    'Auto Save File should clear its check mark when disabled.');
  assert.equal(await page.locator('[data-action="toggle-auto-save"]').getAttribute('aria-pressed'), 'false');

  await fallback.fill('print("disabled auto save")');
  await page.waitForTimeout(1300);
  const afterDisableRecord = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('thodev-obf-workspace', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('sessions', 'readonly');
      const read = transaction.objectStore('sessions').get('current');
      read.onsuccess = () => {
        const result = read.result;
        db.close();
        resolve(result);
      };
      read.onerror = () => reject(read.error);
    };
  }));
  const afterDisableFile = afterDisableRecord.files.find(file => file.name === 'Untitled.lua');
  assert.equal(afterDisableRecord.autoSaveEnabled, false, 'Auto Save File must remain disabled in IndexedDB.');
  assert.equal(afterDisableFile?.source, invalidSource, 'Turning Auto Save off must stop subsequent one-second source writes.');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#auth-controls')?.dataset.authReady === 'true');
  await page.waitForFunction(() => {
    const editor = document.querySelector('#editor-fallback');
    return editor && !editor.hidden;
  });
  assert.equal(await fallback.inputValue(), invalidSource, 'The unsaved edit must not replace the last saved source after refresh.');
  await page.locator('[data-menu-trigger="file"]').click();
  assert.equal(await page.locator('#auto-save-check').getAttribute('class'), 'menu-check',
    'Disabled Auto Save preference must remain disabled after refresh.');
  await context.close();
}


async function runMonacoFlow(browser) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.addInitScript(() => {
    window.__editorTestWorkerMessages = [];
    const NativeWorker = window.Worker;
    window.Worker = function (...args) {
      const worker = new NativeWorker(...args);
      worker.addEventListener('message', event => {
        window.__editorTestWorkerMessages.push({ type: 'message', data: event.data });
      });
      worker.addEventListener('error', event => {
        window.__editorTestWorkerMessages.push({
          type: 'error',
          message: event.message,
          filename: event.filename,
          lineno: event.lineno
        });
      });
      return worker;
    };
    window.Worker.prototype = NativeWorker.prototype;
  });
  const pageErrors = [];
  context.on('page', page => page.on('pageerror', error => pageErrors.push(error.stack || error.message)));
  await mapMonacoPackage(context);

  const page = await context.newPage();
  await page.goto(`${ORIGIN}/editor/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.monaco-editor .view-lines', { timeout: 60000 });
  const gutterInset = await page.evaluate(() => {
    const lineNumber = document.querySelector('#editor-container .monaco-editor .margin-view-overlays .line-numbers');
    const margin = document.querySelector('#editor-container .monaco-editor .margin');
    if (!lineNumber || !margin) return null;
    const lineRect = lineNumber.getBoundingClientRect();
    const marginRect = margin.getBoundingClientRect();
    const transform = getComputedStyle(lineNumber).transform;
    return { inset: lineRect.left - marginRect.left, transform };
  });
  assert.ok(gutterInset && gutterInset.inset >= -1, 'Line numbers should remain within the gutter after moving left. ' + JSON.stringify(gutterInset));
  assert.match(gutterInset.transform, /matrix\(1, 0, 0, 1, 0, 0\)/, 'Gutter should not be pushed inward by the previous 4px offset.');

  const activeStylesheet = await page.evaluate(() => {
    const link = [...document.querySelectorAll('link[rel="stylesheet"]')].find(item => item.getAttribute('href')?.startsWith('/assets/css/editor/styles'));
    if (!link) return null;
    return { href: link.getAttribute('href'), ruleCount: link.sheet?.cssRules?.length || 0 };
  });
  assert.ok(activeStylesheet && activeStylesheet.ruleCount > 100, 'Minified editor stylesheet should remain parseable. ' + JSON.stringify(activeStylesheet));

  await page.evaluate(() => {
    const instance = window.monaco.editor.getEditors()[0];
    instance.setValue('');
    instance.focus();
  });
  await page.keyboard.type('(');
  assert.equal(await page.evaluate(() => window.monaco.editor.getEditors()[0].getValue()), '()');

  await page.evaluate(() => {
    const instance = window.monaco.editor.getEditors()[0];
    instance.setValue('');
    instance.focus();
  });
  await page.keyboard.type('"');
  assert.equal(await page.evaluate(() => window.monaco.editor.getEditors()[0].getValue()), '""');

  await page.evaluate(() => {
    window.monaco.editor.getEditors()[0].setValue('local syntaxColor = 1');
  });
  await page.waitForFunction(() => document.querySelectorAll('.monaco-editor .view-line span').length > 0);

  const workerMessageBaseline = await page.evaluate(() =>
    (window.__editorTestWorkerMessages || []).length
  );
  await page.evaluate(() => {
    window.monaco.editor.getEditors()[0].setValue('local neverUsedByTheTest = 1\nprint("ok")');
  });
  await page.waitForFunction((baseline) =>
    (window.__editorTestWorkerMessages || []).slice(baseline)
      .some(item => item.type === 'message' && item.data?.type === 'result'),
    workerMessageBaseline,
    { timeout: 45000 }
  );
  const diagnosticState = await page.evaluate(baseline => {
    const instance = window.monaco.editor.getEditors()[0];
    const markers = window.monaco.editor.getModelMarkers({ resource: instance.getModel().uri });
    return {
      status: document.querySelector('#diagnostics-status')?.textContent || '',
      warnings: markers.filter(marker => marker.severity === window.monaco.MarkerSeverity.Warning),
      allMarkers: markers,
      workerMessages: (window.__editorTestWorkerMessages || []).slice(baseline)
    };
  }, workerMessageBaseline);
  assert.ok(
    diagnosticState.warnings.length > 0,
    'Expected a live warning marker. Diagnostics state: ' + JSON.stringify(diagnosticState)
  );

  await page.evaluate(() => {
    window.monaco.editor.getEditors()[0].setValue('local =');
  });
  await page.waitForFunction(() => {
    const instance = window.monaco.editor.getEditors()[0];
    return window.monaco.editor.getModelMarkers({ resource: instance.getModel().uri })
      .some(marker => marker.severity === window.monaco.MarkerSeverity.Error);
  }, null, { timeout: 45000 });

  expectNoPageErrors(pageErrors, 'Monaco flow');
  await context.close();
}

const serverReady = new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(PORT, HOST, resolve);
});

let browser;
try {
  await serverReady;
  browser = await chromium.launch({ headless: true });
  await runNotFoundFlow(browser);
  await runLandingAuthFlow(browser);
  await runWorkspaceRestoreFlow(browser);
  await runEmptyWorkspacePersistenceFlow(browser);
  await runDeletePersistsFlow(browser);
  await runFallbackFlow(browser);
  await runAutoSaveFlow(browser);
  await runMonacoFlow(browser);
  process.stdout.write('Editor UI smoke tests passed: custom 404, shared landing/editor auth modal, preserved editor URL, auto save, original download filenames, privacy page, Pastefy raw links, filename extension picker, saved preferences, compiler picker, fallback, Monaco syntax highlighting and live diagnostics.\n');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
