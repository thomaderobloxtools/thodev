import assert from 'node:assert/strict';
import { createDiscordSessionCookie } from '../../discord-auth.js';
import {
  consumePasteLinkQuota,
  grantPasteLinkBonusRefill,
  readPasteLinkQuota
} from '../../paste-link-quota.js';
import { onRequestGet as getQuota } from '../../../api/paste-link/quota.js';
import { onRequestPost as createPaste } from '../../../api/paste-link/create.js';
import { onRequestPost as registerBonus } from '../../../api/paste-link/register.js';

const USER_ID = '123456789012345678';
const SESSION_SECRET = 'test-session-secret-value-at-least-32-characters';
const GRANT_SECRET = 'test-paste-quota-grant-secret-at-least-32-characters';
const now = Date.now();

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
    if (sql.includes('SELECT discord_user_id, period_started_at')) {
      return row ? { ...row } : null;
    }
    const timestamp = Number(values[1]);
    if (sql.includes('bonus_refill_granted_at = COALESCE')) {
      if (!row) {
        const created = {
          discord_user_id: userId,
          period_started_at: timestamp,
          used_count: 0,
          bonus_refill_granted_at: timestamp,
          bonus_refill_used_at: null,
          created_at: timestamp,
          updated_at: timestamp
        };
        this.rows.set(userId, created);
        return { ...created };
      }
      if (row.bonus_refill_granted_at === null) row.bonus_refill_granted_at = timestamp;
      row.updated_at = timestamp;
      return { ...row };
    }
    if (sql.includes('ON CONFLICT(discord_user_id) DO UPDATE SET') && sql.includes('used_count = CASE')) {
      if (!row) {
        const created = {
          discord_user_id: userId,
          period_started_at: timestamp,
          used_count: 1,
          bonus_refill_granted_at: null,
          bonus_refill_used_at: null,
          created_at: timestamp,
          updated_at: timestamp
        };
        this.rows.set(userId, created);
        return { ...created };
      }
      const expired = timestamp - row.period_started_at >= 24 * 60 * 60 * 1000;
      const bonusAvailable = row.bonus_refill_granted_at !== null && row.bonus_refill_used_at === null;
      if (expired) {
        row.period_started_at = timestamp;
        row.used_count = 1;
      } else if (row.used_count < 10) {
        row.used_count += 1;
      } else if (bonusAvailable) {
        row.period_started_at = timestamp;
        row.used_count = 1;
        row.bonus_refill_used_at = timestamp;
      } else {
        return null;
      }
      row.updated_at = timestamp;
      return { ...row };
    }
    throw new Error('Unexpected D1 statement in test: ' + sql.slice(0, 90));
  }
}

const database = new FakeD1();
const user = { id: USER_ID, username: 'pastefy-test' };
const cookie = (await createDiscordSessionCookie(user, 'thodev.site', SESSION_SECRET)).split(';')[0];
const env = {
  AUTH_SESSION_SECRET: SESSION_SECRET,
  KEY_PASTEFY: 'pastefy-test-api-key',
  PASTE_QUOTA_DB: database,
  PASTE_QUOTA_GRANT_SECRET: GRANT_SECRET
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

function makeRequest(path, { method = 'GET', body, rawContent, title, authorization = '', authenticated = true } = {}) {
  const headers = new Headers({ Origin: 'https://thodev.site' });
  if (authenticated) headers.set('Cookie', cookie);
  if (rawContent !== undefined) {
    headers.set('Content-Type', 'text/plain;charset=utf-8');
    headers.set('X-Paste-Title', encodeURIComponent(title || 'obfuscated.lua'));
  } else if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  if (authorization) headers.set('Authorization', authorization);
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

  const beforeRegistration = await getQuota({
    request: makeRequest('/api/paste-link/quota'),
    env
  });
  assert.equal(beforeRegistration.status, 200);
  assert.equal((await beforeRegistration.json()).remaining, 10);

  const unauthorizedGrant = await registerBonus({
    request: makeRequest('/api/paste-link/register', { method: 'POST', body: { userId: USER_ID } }),
    env
  });
  assert.equal(unauthorizedGrant.status, 401);

  const grant = await registerBonus({
    request: makeRequest('/api/paste-link/register', {
      method: 'POST',
      body: { userId: USER_ID },
      authorization: 'Bearer ' + GRANT_SECRET
    }),
    env
  });
  assert.equal(grant.status, 200);
  assert.equal((await grant.json()).bonusRefillAvailable, true);

  const failedPaste = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("exact output")', title: 'demo.obfuscated.lua'
    }),
    env
  });
  assert.equal(failedPaste.status, 201);
  const firstLink = await failedPaste.json();
  assert.equal(firstLink.url, 'https://pastefy.app/abc12345/raw');
  assert.equal(lastPasteContent, 'print("exact output")');
  assert.equal(firstLink.quota.remaining, 9);

  const secondCall = await registerBonus({
    request: makeRequest('/api/paste-link/register', {
      method: 'POST',
      body: { userId: USER_ID },
      authorization: 'Bearer ' + GRANT_SECRET
    }),
    env
  });
  assert.equal(secondCall.status, 200);
  assert.equal((await secondCall.json()).bonusRefillAvailable, true, 'Repeated registration must not consume or duplicate the one-time bonus.');

  failNextPaste = true;
  const pastefyError = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("not charged")', title: 'demo.obfuscated.lua'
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

  const exhaustedWithBonus = await getQuota({ request: makeRequest('/api/paste-link/quota'), env });
  const bonusState = await exhaustedWithBonus.json();
  assert.equal(bonusState.remaining, 0);
  assert.equal(bonusState.bonusRefillAvailable, true);
  assert.equal(bonusState.canGenerate, true);

  const bonusLink = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("bonus refill")', title: 'welcome-refill.obfuscated.lua'
    }),
    env
  });
  assert.equal(bonusLink.status, 201);
  const bonusResult = await bonusLink.json();
  assert.equal(bonusResult.quota.bonusRefillUsed, true);
  assert.equal(bonusResult.quota.remaining, 9);
  assert.equal(bonusResult.quota.bonusRefillAvailable, false);
  assert.equal(bonusResult.quota.bonusRefillUsed, true);

  const secondPack = await readPasteLinkQuota(database, USER_ID);
  assert.equal(secondPack.remaining, 9);

  for (let i = 0; i < 9; i += 1) {
    const consumed = await consumePasteLinkQuota(database, USER_ID);
    assert.ok(consumed, 'The remaining bonus refill uses should be accepted.');
  }

  const limitResponse = await createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent: 'print("over quota")', title: 'demo.obfuscated.lua'
    }),
    env
  });
  assert.equal(limitResponse.status, 429);
  assert.equal(deletePasteCalls, 0, 'An exhausted quota should be rejected before creating another Pastefy paste.');
  const finalQuota = await readPasteLinkQuota(database, USER_ID);
  assert.equal(finalQuota.remaining, 0);
  assert.equal(finalQuota.bonusRefillAvailable, false);
  const nextDayUse = await consumePasteLinkQuota(database, USER_ID, Date.now() + 24 * 60 * 60 * 1000 + 1000);
  assert.ok(nextDayUse, 'The normal 10-use quota should renew after 24 hours.');
  assert.equal(nextDayUse.used_count, 1);

  assert.equal(createPasteCalls, 3, 'Only successful and failed-without-charge requests should reach Pastefy.');
  process.stdout.write('PASS Pastefy raw link creation, signed session, one-time bot bonus, 24-hour quota, failure refund and overflow cleanup\n');
} finally {
  globalThis.fetch = originalFetch;
}
