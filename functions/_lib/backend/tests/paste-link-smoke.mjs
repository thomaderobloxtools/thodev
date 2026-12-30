import assert from 'node:assert/strict';
import { createDiscordSessionCookie } from '../../discord-auth.js';
import { PASTE_LINK_HISTORY_LIMIT, readPasteLinkQuota } from '../../paste-link-quota.js';
import { onRequestGet as getQuota } from '../../../api/paste-link/quota.js';
import { onRequestPost as createPaste } from '../../../api/paste-link/create.js';
import { onRequestPost as deleteLinks } from '../../../api/paste-link/delete.js';

const USER_ID = '123456789012345678';
const SESSION_SECRET = 'test-session-secret-value-at-least-32-characters';
const TURNSTILE_SECRET = 'test-turnstile-secret';

class FakeD1 {
  constructor() {
    this.history = [];
    this.schemaStatements = [];
  }

  prepare(sql) {
    return {
      run: async () => this.executeRun(sql, []),
      bind: (...values) => ({
        first: async () => this.executeFirst(sql, values),
        all: async () => this.executeAll(sql, values),
        run: async () => this.executeRun(sql, values)
      })
    };
  }

  async executeFirst(sql, values) {
    if (sql.includes('SELECT COUNT(*) AS used_count')) {
      return {
        used_count: this.history.filter(row => row.discord_user_id === String(values[0])).length
      };
    }
    if (sql.includes('content_sha256 = ?2')) {
      return this.history
        .filter(row =>
          row.discord_user_id === String(values[0]) &&
          row.content_sha256 === String(values[1])
        )
        .sort((a, b) => b.created_at - a.created_at)[0] || null;
    }
    if (sql.includes('AND paste_id = ?2')) {
      return this.history.find(row =>
        row.discord_user_id === String(values[0]) &&
        row.paste_id === String(values[1])
      ) || null;
    }
    if (sql.includes('INSERT INTO paste_link_history')) {
      const [userId, pasteId, rawUrl, title, hash, createdAt, limit] = values;
      if (this.history.filter(row => row.discord_user_id === String(userId)).length >= Number(limit)) {
        return null;
      }
      const row = {
        discord_user_id: String(userId),
        paste_id: String(pasteId),
        raw_url: String(rawUrl),
        title: String(title),
        content_sha256: String(hash),
        created_at: Number(createdAt)
      };
      this.history.push(row);
      return { ...row };
    }
    throw new Error('Unexpected D1 first statement: ' + sql.slice(0, 120));
  }

  async executeAll(sql, values) {
    if (!sql.includes('FROM paste_link_history')) {
      throw new Error('Unexpected D1 all statement: ' + sql.slice(0, 100));
    }
    const userId = String(values[0]);
    const limit = Number(values[1] || PASTE_LINK_HISTORY_LIMIT);
    return {
      results: this.history
        .filter(row => row.discord_user_id === userId)
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, limit)
        .map(row => ({ ...row }))
    };
  }

  async executeRun(sql, values) {
    if (/^CREATE (?:TABLE|INDEX) IF NOT EXISTS/i.test(sql.trim())) {
      this.schemaStatements.push(sql.trim());
      return { success: true, meta: { changes: 0 } };
    }
    if (sql.includes('DELETE FROM paste_link_history')) {
      const [userId, pasteId] = values;
      const before = this.history.length;
      this.history = this.history.filter(row =>
        !(row.discord_user_id === String(userId) && row.paste_id === String(pasteId))
      );
      return { success: true, meta: { changes: before - this.history.length } };
    }
    throw new Error('Unexpected D1 run statement: ' + sql.slice(0, 120));
  }
}

const database = new FakeD1();
const cookie = (await createDiscordSessionCookie(
  { id: USER_ID, username: 'pastefy-test' },
  'thodev.site',
  SESSION_SECRET
)).split(';')[0];
const env = {
  AUTH_SESSION_SECRET: SESSION_SECRET,
  KEY_PASTEFY: 'pastefy-test-api-key',
  TURNSTILE_SECRET_KEY: TURNSTILE_SECRET,
  TURNSTILE_SITE_KEY: 'test-turnstile-site-key',
  PASTE_QUOTA_DB: database
};

let createPasteCalls = 0;
let deletePasteCalls = 0;
let turnstileCalls = 0;
let rejectNextTurnstile = false;
let failNextPaste = false;
const deletedRemoteIds = [];
const originalFetch = globalThis.fetch;

globalThis.fetch = async (input, options = {}) => {
  const target = String(input);
  if (target === 'https://challenges.cloudflare.com/turnstile/v0/siteverify' && options.method === 'POST') {
    turnstileCalls += 1;
    const params = new URLSearchParams(options.body);
    assert.equal(params.get('secret'), TURNSTILE_SECRET);
    assert.ok(params.get('response'), 'Siteverify should receive a one-time browser token.');
    assert.equal(params.get('action'), null, 'The server validates action from the Siteverify response, not from the request body.');
    if (rejectNextTurnstile) {
      rejectNextTurnstile = false;
      return Response.json({
        success: false,
        hostname: 'thodev.site',
        action: 'thodev_raw_link'
      });
    }
    return Response.json({
      success: true,
      hostname: 'thodev.site',
      action: 'thodev_raw_link'
    });
  }

  if (target === 'https://pastefy.app/api/v2/paste' && options.method === 'POST') {
    createPasteCalls += 1;
    const body = JSON.parse(options.body);
    assert.equal(options.headers.Authorization, 'Bearer pastefy-test-api-key');
    assert.equal(body.visibility, 'UNLISTED');
    assert.equal(body.encrypted, false);
    if (failNextPaste) {
      failNextPaste = false;
      return Response.json({ message: 'Pastefy test failure' }, { status: 503 });
    }
    const id = createPasteCalls === 1
      ? 'abc12345'
      : createPasteCalls === 2
        ? 'def67890'
        : 'id' + String(createPasteCalls).padStart(6, '0');
    return Response.json({
      success: true,
      paste: { id, raw_url: '/' + id + '/raw', title: body.title }
    });
  }

  if (target.startsWith('https://pastefy.app/api/v2/paste/') && options.method === 'DELETE') {
    deletePasteCalls += 1;
    deletedRemoteIds.push(target.split('/').pop());
    return Response.json({ success: true });
  }

  throw new Error('Unexpected external fetch: ' + target);
};

let tokenCounter = 0;
function makeRequest(path, {
  method = 'GET',
  body,
  rawContent,
  title,
  authenticated = true,
  token = true,
  allowDuplicate = false
} = {}) {
  const headers = new Headers({ Origin: 'https://thodev.site' });
  if (authenticated) headers.set('Cookie', cookie);
  if (method === 'POST' && token) {
    headers.set('X-Turnstile-Token', 'test-turnstile-token-' + (++tokenCounter));
  }
  if (rawContent !== undefined) {
    headers.set('Content-Type', 'text/plain;charset=utf-8');
    headers.set('X-Paste-Title', encodeURIComponent(title || 'obfuscated.lua'));
    if (allowDuplicate) headers.set('X-Allow-Duplicate', 'true');
  } else if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  return new Request('https://thodev.site' + path, {
    method,
    headers,
    body: rawContent !== undefined
      ? rawContent
      : body === undefined
        ? undefined
        : JSON.stringify(body)
  });
}

try {
  const unauthorized = await getQuota({
    request: makeRequest('/api/paste-link/quota', { authenticated: false }),
    env
  });
  assert.equal(unauthorized.status, 401);

  const initial = await (await getQuota({
    request: makeRequest('/api/paste-link/quota'),
    env
  })).json();
  assert.equal(initial.limit, 100);
  assert.equal(initial.remaining, 100);
  assert.equal(initial.resetAt, null);

  const noToken = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("no token")',
      token: false
    }),
    env
  });
  assert.equal(noToken.status, 403);
  assert.equal(createPasteCalls, 0);

  rejectNextTurnstile = true;
  const rejected = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("bad token")'
    }),
    env
  });
  assert.equal(rejected.status, 403);
  assert.equal(createPasteCalls, 0);

  const firstResponse = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("first")',
      title: 'first.obfuscated.lua'
    }),
    env
  });
  assert.equal(firstResponse.status, 201);
  const first = await firstResponse.json();
  assert.equal(first.url, 'https://pastefy.app/abc12345/raw');
  assert.equal(first.pasteId, 'abc12345');
  assert.equal(first.quota.remaining, 99);

  const hashBytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('print("first")')
  );
  const fingerprint = Array.from(new Uint8Array(hashBytes), byte =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  const duplicateLookup = await getQuota({
    request: makeRequest('/api/paste-link/quota?hash=' + fingerprint),
    env
  });
  assert.equal(duplicateLookup.status, 200);
  assert.equal((await duplicateLookup.json()).duplicate.url, first.url);

  const duplicateDenied = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("first")',
      title: 'first.obfuscated.lua'
    }),
    env
  });
  assert.equal(duplicateDenied.status, 409);
  assert.equal((await duplicateDenied.json()).code, 'duplicate_output');
  assert.equal(createPasteCalls, 1);

  const duplicateAllowed = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("first")',
      title: 'first.obfuscated.lua',
      allowDuplicate: true
    }),
    env
  });
  assert.equal(duplicateAllowed.status, 201);
  const second = await duplicateAllowed.json();
  assert.equal(second.url, 'https://pastefy.app/def67890/raw');
  assert.equal(second.quota.remaining, 98);

  const history = await (await getQuota({
    request: makeRequest('/api/paste-link/quota?history=1'),
    env
  })).json();
  assert.equal(history.items.length, 2);
  assert.equal(history.items[0].pasteId, second.pasteId);
  assert.equal(history.items[0].url, second.url);
  assert.equal(history.quota.remaining, 98);

  failNextPaste = true;
  const failedPaste = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("pastefy failure")',
      title: 'failure.lua'
    }),
    env
  });
  assert.equal(failedPaste.status, 502);
  assert.equal((await readPasteLinkQuota(database, USER_ID)).remaining, 98);

  for (let index = 0; index < 98; index += 1) {
    const id = 'fill' + String(index).padStart(4, '0');
    database.history.push({
      discord_user_id: USER_ID,
      paste_id: id,
      raw_url: 'https://pastefy.app/' + id + '/raw',
      title: 'filler.lua',
      content_sha256: String(index).padStart(64, '0'),
      created_at: Date.now() + index
    });
  }

  assert.equal((await readPasteLinkQuota(database, USER_ID)).remaining, 0);
  const createCallsAtCapacity = createPasteCalls;
  const fullCreate = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("full history")',
      title: 'full.lua'
    }),
    env
  });
  assert.equal(fullCreate.status, 409);
  assert.equal((await fullCreate.json()).code, 'history_limit_reached');
  assert.equal(createPasteCalls, createCallsAtCapacity,
    'A full history must be rejected before reaching Pastefy.');

  const deleteOneResponse = await deleteLinks({
    request: makeRequest('/api/paste-link/delete', {
      method: 'POST',
      body: { pasteId: 'fill0000' }
    }),
    env
  });
  assert.equal(deleteOneResponse.status, 200);
  const deleteOne = await deleteOneResponse.json();
  assert.equal(deleteOne.deleted, 1);
  assert.equal(deleteOne.failed, 0);
  assert.equal(deleteOne.quota.remaining, 1);
  assert.ok(deletedRemoteIds.includes('fill0000'));

  const reusedSlot = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("slot reused")',
      title: 'slot.lua'
    }),
    env
  });
  assert.equal(reusedSlot.status, 201);
  assert.equal((await reusedSlot.json()).quota.remaining, 0);

  const deleteWithoutToken = await deleteLinks({
    request: makeRequest('/api/paste-link/delete', {
      method: 'POST',
      body: { all: true },
      token: false
    }),
    env
  });
  assert.equal(deleteWithoutToken.status, 403);

  const deleteAllResponse = await deleteLinks({
    request: makeRequest('/api/paste-link/delete', {
      method: 'POST',
      body: { all: true }
    }),
    env
  });
  assert.equal(deleteAllResponse.status, 200);
  const deleteAll = await deleteAllResponse.json();
  assert.equal(deleteAll.deleted, 100);
  assert.equal(deleteAll.failed, 0);
  assert.equal(deleteAll.quota.remaining, 100);
  assert.equal((await readPasteLinkQuota(database, USER_ID)).used, 0);
  assert.equal(database.history.filter(row => row.discord_user_id === USER_ID).length, 0);
  assert.ok(deletePasteCalls >= 101);
  assert.ok(turnstileCalls >= 8);
  process.stdout.write('PASS 100 active Pastefy links, single/all delete, capacity reuse, duplicates and Turnstile.\n');
} finally {
  globalThis.fetch = originalFetch;
}
