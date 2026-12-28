import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDiscordSessionCookie } from '../../discord-auth.js';
import {
  PASTE_LINK_DAILY_LIMIT,
  consumePasteLinkQuota,
  getPasteLinkQuotaPeriod,
  readPasteLinkQuota
} from '../../paste-link-quota.js';
import { onRequestGet as getQuota } from '../../../api/paste-link/quota.js';
import { onRequestPost as createPaste } from '../../../api/paste-link/create.js';

const USER_ID = '123456789012345678';
const SESSION_SECRET = 'test-session-secret-value-at-least-32-characters';
const TURNSTILE_SECRET = 'test-turnstile-secret';
const now = Date.now();

class FakeD1 {
  constructor() {
    this.rows = new Map();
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
    if (sql.includes('FROM paste_link_history')) {
      const [userId, hash] = values;
      return this.history
        .filter(row => row.discord_user_id === String(userId) && (!hash || row.content_sha256 === String(hash)))
        .sort((a, b) => b.created_at - a.created_at)[0] || null;
    }

    const userId = String(values[0]);
    const row = this.rows.get(userId);
    if (sql.includes('SELECT discord_user_id, period_started_at, used_count')) {
      return row ? { ...row } : null;
    }
    if (!sql.includes('INSERT INTO paste_link_quota')) {
      throw new Error('Unexpected D1 first statement in test: ' + sql.slice(0, 90));
    }

    const periodStartedAt = Number(values[1]);
    const timestamp = Number(values[2] ?? periodStartedAt);
    if (!row) {
      const created = {
        discord_user_id: userId,
        period_started_at: periodStartedAt,
        used_count: 1,
        created_at: timestamp,
        updated_at: timestamp
      };
      this.rows.set(userId, created);
      return { ...created };
    }

    const expired = periodStartedAt > row.period_started_at;
    if (expired) {
      row.period_started_at = periodStartedAt;
      row.used_count = 1;
    } else if (row.used_count < PASTE_LINK_DAILY_LIMIT) {
      row.used_count += 1;
    } else {
      return null;
    }
    row.updated_at = timestamp;
    return { ...row };
  }

  async executeAll(sql, values) {
    if (!sql.includes('FROM paste_link_history')) {
      throw new Error('Unexpected D1 all statement in test: ' + sql.slice(0, 90));
    }
    const userId = String(values[0]);
    const limit = Number(values[1]);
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
    if (sql.includes('INSERT INTO paste_link_history')) {
      const [userId, pasteId, rawUrl, title, hash, createdAt] = values;
      this.history.push({
        discord_user_id: String(userId),
        paste_id: String(pasteId),
        raw_url: String(rawUrl),
        title: String(title),
        content_sha256: String(hash),
        created_at: Number(createdAt)
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.includes('DELETE FROM paste_link_history')) {
      const [userId, pasteId] = values;
      const before = this.history.length;
      this.history = this.history.filter(row =>
        !(row.discord_user_id === String(userId) && row.paste_id === String(pasteId))
      );
      return { success: true, meta: { changes: before - this.history.length } };
    }
    throw new Error('Unexpected D1 run statement in test: ' + sql.slice(0, 90));
  }
}

const database = new FakeD1();
const user = { id: USER_ID, username: 'pastefy-test' };
const cookie = (await createDiscordSessionCookie(user, 'thodev.site', SESSION_SECRET)).split(';')[0];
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
let lastPasteContent = null;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
  const target = String(input);
  if (target === 'https://challenges.cloudflare.com/turnstile/v0/siteverify' && options.method === 'POST') {
    turnstileCalls += 1;
    const params = new URLSearchParams(options.body);
    assert.equal(params.get('secret'), TURNSTILE_SECRET);
    assert.ok(params.get('response'), 'Siteverify receives the one-time browser token.');
    if (rejectNextTurnstile) {
      rejectNextTurnstile = false;
      return Response.json({ success: false, hostname: 'thodev.site', action: 'thodev_raw_link' }, { status: 200 });
    }
    return Response.json({
      success: true,
      hostname: 'thodev.site',
      action: 'thodev_raw_link'
    }, { status: 200 });
  }

  if (target === 'https://pastefy.app/api/v2/paste' && options.method === 'POST') {
    createPasteCalls += 1;
    const body = JSON.parse(options.body);
    lastPasteContent = body.content;
    assert.equal(options.headers.Authorization, 'Bearer pastefy-test-api-key');
    assert.equal(body.visibility, 'UNLISTED');
    assert.equal(body.encrypted, false);
    if (failNextPaste) {
      failNextPaste = false;
      return Response.json({ message: 'Pastefy test failure' }, { status: 503 });
    }
    const ids = ['abc12345', 'def67890', 'ghi12345'];
    const id = ids[createPasteCalls - 1] || ('id' + String(createPasteCalls).padStart(6, '0'));
    return Response.json({
      success: true,
      paste: { id, raw_url: '/' + id + '/raw', title: body.title }
    }, { status: 200 });
  }
  if (target.startsWith('https://pastefy.app/api/v2/paste/') && options.method === 'DELETE') {
    deletePasteCalls += 1;
    return Response.json({ success: true }, { status: 200 });
  }
  throw new Error('Unexpected external fetch: ' + target);
};

let tokenCounter = 0;
function makeRequest(path, { method = 'GET', body, rawContent, title, authenticated = true, token = true, allowDuplicate = false } = {}) {
  const headers = new Headers({ Origin: 'https://thodev.site' });
  if (authenticated) headers.set('Cookie', cookie);
  if (rawContent !== undefined) {
    headers.set('Content-Type', 'text/plain;charset=utf-8');
    headers.set('X-Paste-Title', encodeURIComponent(title || 'obfuscated.lua'));
    if (token) headers.set('X-Turnstile-Token', 'valid-turnstile-token-' + (++tokenCounter));
    if (allowDuplicate) headers.set('X-Allow-Duplicate', 'true');
  } else if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  return new Request('https://thodev.site' + path, {
    method,
    headers,
    body: rawContent !== undefined ? rawContent : body === undefined ? undefined : JSON.stringify(body)
  });
}

try {
  const unauthorizedQuota = await getQuota({
    request: makeRequest('/api/paste-link/quota', { authenticated: false }),
    env
  });
  assert.equal(unauthorizedQuota.status, 401);

  const initialQuotaResponse = await getQuota({
    request: makeRequest('/api/paste-link/quota'),
    env
  });
  assert.equal(initialQuotaResponse.status, 200);
  const initialQuota = await initialQuotaResponse.json();
  assert.deepEqual(Object.keys(initialQuota).sort(), ['limit', 'remaining', 'resetAt']);
  assert.equal(initialQuota.remaining, PASTE_LINK_DAILY_LIMIT);
  assert.equal(initialQuota.limit, 20);
  assert.equal(initialQuota.resetAt, getPasteLinkQuotaPeriod(Date.now()).resetAt,
    'The quota resets at the next 00:00 Vietnam time.');

  const missingToken = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST', rawContent: 'print("missing token")', token: false
    }),
    env
  });
  assert.equal(missingToken.status, 403);
  assert.equal(createPasteCalls, 0);

  rejectNextTurnstile = true;
  const rejectedVerification = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST', rawContent: 'print("rejected token")'
    }),
    env
  });
  assert.equal(rejectedVerification.status, 403);
  assert.equal(createPasteCalls, 0);

  const exactOutput = 'print("exact output")';
  const failedPaste = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: exactOutput,
      title: 'demo.obfuscated.lua'
    }),
    env
  });
  assert.equal(failedPaste.status, 201);
  const firstLink = await failedPaste.json();
  assert.equal(firstLink.url, 'https://pastefy.app/abc12345/raw');
  assert.equal(lastPasteContent, exactOutput);
  assert.equal(firstLink.quota.remaining, 19);
  assert.equal(database.schemaStatements.length, 3, 'The first raw-link creation initializes the history table and indexes automatically.');

  const expectedHash = createHash('sha256').update(exactOutput, 'utf8').digest('hex');
  const duplicateLookup = await getQuota({
    request: makeRequest('/api/paste-link/quota?hash=' + expectedHash),
    env
  });
  assert.equal(duplicateLookup.status, 200);
  assert.equal((await duplicateLookup.json()).duplicate.url, firstLink.url);
  assert.equal(database.schemaStatements.length, 3, 'The schema initializer runs only once per active D1 connection.');

  const duplicateDenied = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST', rawContent: exactOutput, title: 'demo.obfuscated.lua'
    }),
    env
  });
  assert.equal(duplicateDenied.status, 409);
  assert.equal((await duplicateDenied.json()).code, 'duplicate_output');
  assert.equal(createPasteCalls, 1, 'Duplicate output is blocked before creating another Pastefy paste.');

  const duplicateConfirmed = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST', rawContent: exactOutput, title: 'demo.obfuscated.lua', allowDuplicate: true
    }),
    env
  });
  assert.equal(duplicateConfirmed.status, 201);
  const secondLink = await duplicateConfirmed.json();
  assert.equal(secondLink.url, 'https://pastefy.app/def67890/raw');
  assert.equal(secondLink.quota.remaining, 18);

  const historyResponse = await getQuota({
    request: makeRequest('/api/paste-link/quota?history=1'),
    env
  });
  assert.equal(historyResponse.status, 200);
  const history = await historyResponse.json();
  assert.equal(history.items.length, 2);
  assert.equal(history.items[0].url, secondLink.url);
  assert.equal(history.items[1].url, firstLink.url);

  failNextPaste = true;
  const pastefyError = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("not charged")',
      title: 'demo.obfuscated.lua'
    }),
    env
  });
  assert.equal(pastefyError.status, 502);
  const afterFailure = await getQuota({ request: makeRequest('/api/paste-link/quota'), env });
  assert.equal((await afterFailure.json()).remaining, 18);

  for (let i = 0; i < 18; i += 1) {
    const consumed = await consumePasteLinkQuota(database, USER_ID);
    assert.ok(consumed, 'The remaining daily quota uses should be accepted.');
  }

  const exhaustedResponse = await getQuota({ request: makeRequest('/api/paste-link/quota'), env });
  const exhaustedQuota = await exhaustedResponse.json();
  assert.equal(exhaustedQuota.remaining, 0);

  const limitResponse = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("over quota")',
      title: 'demo.obfuscated.lua'
    }),
    env
  });
  assert.equal(limitResponse.status, 429);
  assert.equal(createPasteCalls, 3, 'Requests over quota must not reach Pastefy.');
  assert.equal(deletePasteCalls, 0);

  const finalQuota = await readPasteLinkQuota(database, USER_ID);
  assert.equal(finalQuota.remaining, 0);

  const resetAt = getPasteLinkQuotaPeriod(now).resetAt;
  const beforeMidnight = await readPasteLinkQuota(database, USER_ID, resetAt - 1);
  assert.equal(beforeMidnight.remaining, 0, 'The daily quota remains exhausted until Vietnam midnight.');
  const afterMidnight = resetAt + 1000;
  const nextDayUse = await consumePasteLinkQuota(database, USER_ID, afterMidnight);
  assert.ok(nextDayUse, 'The 20-use quota resets at 00:00 Vietnam time.');
  assert.equal(nextDayUse.used_count, 1);
  assert.equal(nextDayUse.period_started_at, getPasteLinkQuotaPeriod(afterMidnight).periodStartedAt);
  const resetQuota = await readPasteLinkQuota(database, USER_ID, afterMidnight);
  assert.equal(resetQuota.remaining, PASTE_LINK_DAILY_LIMIT - 1);

  assert.ok(turnstileCalls >= 6, 'Each create attempt with a token reaches Turnstile Siteverify.');
  process.stdout.write('PASS per-link Turnstile, duplicate warnings, raw-link history, quota enforcement and reset\n');
} finally {
  globalThis.fetch = originalFetch;
}
