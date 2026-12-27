import assert from 'node:assert/strict';
import { createDiscordSessionCookie } from '../../discord-auth.js';
import {
  consumePasteLinkQuota,
  readPasteLinkQuota
} from '../../paste-link-quota.js';
import { onRequestGet as getQuota } from '../../../api/paste-link/quota.js';
import { onRequestPost as createPaste } from '../../../api/paste-link/create.js';

const USER_ID = '123456789012345678';
const SESSION_SECRET = 'test-session-secret-value-at-least-32-characters';

class FakeD1 {
  constructor() { this.rows = new Map(); }
  prepare(sql) {
    return {
      bind: (...values) => ({
        first: async () => this.execute(sql, values)
      })
    };
  }
  async execute(sql, values) {
    const userId = String(values[0]);
    const row = this.rows.get(userId);
    if (sql.includes('SELECT discord_user_id, period_started_at, used_count')) {
      return row ? { ...row } : null;
    }
    if (!sql.includes('INSERT INTO paste_link_quota')) {
      throw new Error('Unexpected D1 statement in test: ' + sql.slice(0, 90));
    }

    const timestamp = Number(values[1]);
    if (!row) {
      const created = {
        discord_user_id: userId,
        period_started_at: timestamp,
        used_count: 1,
        created_at: timestamp,
        updated_at: timestamp
      };
      this.rows.set(userId, created);
      return { ...created };
    }

    const expired = timestamp - row.period_started_at >= 24 * 60 * 60 * 1000;
    if (expired) {
      row.period_started_at = timestamp;
      row.used_count = 1;
    } else if (row.used_count < 10) {
      row.used_count += 1;
    } else {
      return null;
    }
    row.updated_at = timestamp;
    return { ...row };
  }
}

const database = new FakeD1();
const user = { id: USER_ID, username: 'pastefy-test' };
const cookie = (await createDiscordSessionCookie(user, 'thodev.site', SESSION_SECRET)).split(';')[0];
const env = {
  AUTH_SESSION_SECRET: SESSION_SECRET,
  KEY_PASTEFY: 'pastefy-test-api-key',
  PASTE_QUOTA_DB: database
};

let createPasteCalls = 0;
let deletePasteCalls = 0;
let failNextPaste = false;
let lastPasteContent = null;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
  const target = String(input);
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
    return Response.json({
      success: true,
      paste: { id: 'abc12345', raw_url: '/abc12345/raw', title: body.title }
    }, { status: 200 });
  }
  if (target === 'https://pastefy.app/api/v2/paste/abc12345' && options.method === 'DELETE') {
    deletePasteCalls += 1;
    return Response.json({ success: true }, { status: 200 });
  }
  throw new Error('Unexpected external fetch: ' + target);
};

function makeRequest(path, { method = 'GET', body, rawContent, title, authenticated = true } = {}) {
  const headers = new Headers({ Origin: 'https://thodev.site' });
  if (authenticated) headers.set('Cookie', cookie);
  if (rawContent !== undefined) {
    headers.set('Content-Type', 'text/plain;charset=utf-8');
    headers.set('X-Paste-Title', encodeURIComponent(title || 'obfuscated.lua'));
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
  assert.equal(initialQuota.remaining, 10);
  assert.equal(initialQuota.canGenerate, true);
  assert.equal(Object.hasOwn(initialQuota, 'bonusRefillAvailable'), false);

  const failedPaste = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("exact output")',
      title: 'demo.obfuscated.lua'
    }),
    env
  });
  assert.equal(failedPaste.status, 201);
  const firstLink = await failedPaste.json();
  assert.equal(firstLink.url, 'https://pastefy.app/abc12345/raw');
  assert.equal(lastPasteContent, 'print("exact output")');
  assert.equal(firstLink.quota.remaining, 9);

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
  assert.equal((await afterFailure.json()).remaining, 9, 'Pastefy failure must not charge a quota use.');

  for (let i = 0; i < 9; i += 1) {
    const consumed = await consumePasteLinkQuota(database, USER_ID);
    assert.ok(consumed, 'The remaining daily quota uses should be accepted.');
  }

  const exhaustedResponse = await getQuota({ request: makeRequest('/api/paste-link/quota'), env });
  const exhaustedQuota = await exhaustedResponse.json();
  assert.equal(exhaustedQuota.remaining, 0);
  assert.equal(exhaustedQuota.canGenerate, false);
  assert.equal(Object.hasOwn(exhaustedQuota, 'bonusRefillAvailable'), false);

  const limitResponse = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("over quota")',
      title: 'demo.obfuscated.lua'
    }),
    env
  });
  assert.equal(limitResponse.status, 429);
  assert.equal(deletePasteCalls, 0, 'An exhausted quota should be rejected before creating another Pastefy paste.');
  assert.equal(createPasteCalls, 2, 'Requests over quota must not reach Pastefy.');

  const finalQuota = await readPasteLinkQuota(database, USER_ID);
  assert.equal(finalQuota.remaining, 0);
  assert.equal(finalQuota.canGenerate, false);

  const nextDayUse = await consumePasteLinkQuota(database, USER_ID, Date.now() + 24 * 60 * 60 * 1000 + 1000);
  assert.ok(nextDayUse, 'The normal 10-use quota should reset after 24 hours.');
  assert.equal(nextDayUse.used_count, 1);
  const resetQuota = await readPasteLinkQuota(database, USER_ID, Date.now() + 24 * 60 * 60 * 1000 + 1000);
  assert.equal(resetQuota.remaining, 9);
  assert.equal(resetQuota.canGenerate, true);

  process.stdout.write('PASS Pastefy raw links, signed sessions, strict 10-link 24-hour quota, failure refund and quota reset\n');
} finally {
  globalThis.fetch = originalFetch;
}
