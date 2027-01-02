import assert from 'node:assert/strict';
import { createDiscordSessionCookie } from '../../discord-auth.js';
import {
  PASTE_LINK_DAILY_LIMIT,
  PASTE_LINK_HISTORY_LIMIT,
  insertPasteLinkUsageIfBelowLimit,
  readPasteLinkQuota
} from '../../paste-link-quota.js';
import { onRequestGet as getQuota } from '../../../api/paste-link/quota.js';
import { onRequestPost as createPaste } from '../../../api/paste-link/create.js';
import { onRequestPost as deleteLinks } from '../../../api/paste-link/delete.js';

const USER_ID = '123456789012345678';
const SESSION_SECRET = 'test-session-secret-value-at-least-32-characters';
const DAY_MS = 24 * 60 * 60 * 1000;

class FakeD1 {
  constructor() {
    this.history = [];
    this.usage = [];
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
    if (sql.includes('SELECT COUNT(*) AS used_count FROM paste_link_usage')) {
      const [userId, startAt, resetAt] = values;
      return {
        used_count: this.usage.filter(row =>
          row.discord_user_id === String(userId) &&
          row.created_at >= Number(startAt) && row.created_at < Number(resetAt)
        ).length
      };
    }
    if (sql.includes('SELECT COUNT(*) AS used_count FROM paste_link_history')) {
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
    if (sql.includes('INSERT INTO paste_link_usage')) {
      const [userId, pasteId, createdAt, startAt, resetAt, limit] = values;
      const used = this.usage.filter(row =>
        row.discord_user_id === String(userId) &&
        row.created_at >= Number(startAt) && row.created_at < Number(resetAt)
      ).length;
      if (used >= Number(limit)) return null;
      const row = {
        discord_user_id: String(userId),
        paste_id: String(pasteId),
        created_at: Number(createdAt)
      };
      this.usage.push(row);
      return { ...row };
    }
    throw new Error('Unexpected D1 first statement: ' + sql.slice(0, 140));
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
    if (sql.includes('INSERT OR IGNORE INTO paste_link_usage')) {
      const cutoff = Number(values[0]);
      for (const row of this.history) {
        if (row.created_at <= cutoff) continue;
        const exists = this.usage.some(item =>
          item.discord_user_id === row.discord_user_id && item.paste_id === row.paste_id
        );
        if (!exists) this.usage.push({
          discord_user_id: row.discord_user_id,
          paste_id: row.paste_id,
          created_at: row.created_at
        });
      }
      return { success: true, meta: { changes: this.usage.length } };
    }
    if (sql.includes('DELETE FROM paste_link_history')) {
      const [userId, pasteId] = values;
      const before = this.history.length;
      this.history = this.history.filter(row =>
        !(row.discord_user_id === String(userId) && row.paste_id === String(pasteId))
      );
      return { success: true, meta: { changes: before - this.history.length } };
    }
    throw new Error('Unexpected D1 run statement: ' + sql.slice(0, 140));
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
  PASTE_QUOTA_DB: database
};

let createPasteCalls = 0;
let deletePasteCalls = 0;
let failNextPaste = false;
const deletedRemoteIds = [];
const originalFetch = globalThis.fetch;

globalThis.fetch = async (input, options = {}) => {
  const target = String(input);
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

function makeRequest(path, {
  method = 'GET',
  body,
  rawContent,
  title,
  authenticated = true,
  allowDuplicate = false
} = {}) {
  const headers = new Headers({ Origin: 'https://thodev.site' });
  if (authenticated) headers.set('Cookie', cookie);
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

async function createRawLink(rawContent, options = {}) {
  return createPaste({
    request: makeRequest('/api/paste-link/create', {
      method: 'POST',
      rawContent,
      title: options.title || 'test.obfuscated.lua',
      allowDuplicate: options.allowDuplicate === true
    }),
    env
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
  assert.equal(initial.limit, PASTE_LINK_DAILY_LIMIT);
  assert.equal(initial.used, 0);
  assert.equal(initial.remaining, PASTE_LINK_DAILY_LIMIT);
  assert.equal(initial.history.limit, PASTE_LINK_HISTORY_LIMIT);
  assert.equal(initial.history.used, 0);
  assert.equal(initial.history.remaining, PASTE_LINK_HISTORY_LIMIT);
  assert.ok(initial.resetAt > Date.now(), 'The next Vietnam midnight must be exposed even before the quota is full.');

  const firstResponse = await createRawLink('print("first")', { title: 'first.obfuscated.lua' });
  assert.equal(firstResponse.status, 201, 'Discord-authenticated link creation must work without any CAPTCHA token.');
  const first = await firstResponse.json();
  assert.equal(first.url, 'https://pastefy.app/abc12345/raw');
  assert.equal(first.pasteId, 'abc12345');
  assert.equal(first.quota.limit, 20);
  assert.equal(first.quota.used, 1);
  assert.equal(first.quota.remaining, 19);
  assert.equal(first.quota.history.used, 1);
  assert.equal(first.quota.history.remaining, 99);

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

  const duplicateDenied = await createRawLink('print("first")', { title: 'first.obfuscated.lua' });
  assert.equal(duplicateDenied.status, 409);
  assert.equal((await duplicateDenied.json()).code, 'duplicate_output');
  assert.equal(createPasteCalls, 1);

  const duplicateAllowed = await createRawLink('print("first")', {
    title: 'first.obfuscated.lua',
    allowDuplicate: true
  });
  assert.equal(duplicateAllowed.status, 201);
  const second = await duplicateAllowed.json();
  assert.equal(second.url, 'https://pastefy.app/def67890/raw');
  assert.equal(second.quota.used, 2);
  assert.equal(second.quota.remaining, 18);

  const history = await (await getQuota({
    request: makeRequest('/api/paste-link/quota?history=1'),
    env
  })).json();
  assert.equal(history.items.length, 2);
  assert.equal(history.items[0].pasteId, second.pasteId);
  assert.equal(history.items[0].url, second.url);
  assert.equal(history.quota.used, 2);
  assert.equal(history.quota.remaining, 18);
  assert.equal(history.quota.history.used, 2);
  assert.equal(history.quota.history.remaining, 98);

  failNextPaste = true;
  const failedPaste = await createRawLink('print("pastefy failure")', { title: 'failure.lua' });
  assert.equal(failedPaste.status, 502);
  assert.equal((await readPasteLinkQuota(database, USER_ID)).used, 2,
    'A Pastefy request that fails before publishing must not consume a daily create.');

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

  let fullQuota = await readPasteLinkQuota(database, USER_ID);
  assert.equal(fullQuota.history.used, 100);
  assert.equal(fullQuota.history.remaining, 0);
  const createCallsAtCapacity = createPasteCalls;
  const fullHistoryCreate = await createRawLink('print("full history")', { title: 'full.lua' });
  assert.equal(fullHistoryCreate.status, 409);
  assert.equal((await fullHistoryCreate.json()).code, 'history_limit_reached');
  assert.equal(createPasteCalls, createCallsAtCapacity,
    'A full history must be rejected before reaching Pastefy.');
  assert.equal((await readPasteLinkQuota(database, USER_ID)).used, 2,
    'A history-capacity rejection must not consume a daily create.');

  const deleteOneResponse = await deleteLinks({
    request: makeRequest('/api/paste-link/delete', {
      method: 'POST',
      body: { pasteId: 'fill0000' }
    }),
    env
  });
  assert.equal(deleteOneResponse.status, 200, 'Link deletion must not require a CAPTCHA token.');
  const deleteOne = await deleteOneResponse.json();
  assert.equal(deleteOne.deleted, 1);
  assert.equal(deleteOne.failed, 0);
  assert.equal(deleteOne.quota.remaining, 18);
  assert.equal(deleteOne.quota.history.remaining, 1);
  assert.ok(deletedRemoteIds.includes('fill0000'));

  const reusedSlot = await createRawLink('print("slot reused")', { title: 'slot.lua' });
  assert.equal(reusedSlot.status, 201);
  const reused = await reusedSlot.json();
  assert.equal(reused.quota.used, 3);
  assert.equal(reused.quota.remaining, 17);
  assert.equal(reused.quota.history.used, 100);
  assert.equal(reused.quota.history.remaining, 0);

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
  assert.equal(deleteAll.quota.remaining, 17,
    'Delete All must never refund daily raw-link creation quota.');
  assert.equal(deleteAll.quota.history.used, 0);
  assert.equal(deleteAll.quota.history.remaining, 100);
  assert.equal((await readPasteLinkQuota(database, USER_ID)).used, 3);
  assert.equal((await readPasteLinkQuota(database, USER_ID)).history.used, 0);
  assert.equal(database.history.filter(row => row.discord_user_id === USER_ID).length, 0);
  assert.equal(database.usage.filter(row => row.discord_user_id === USER_ID).length, 3);
  assert.ok(deletePasteCalls >= 101);

  for (let index = 0; index < PASTE_LINK_DAILY_LIMIT - 3; index += 1) {
    const id = 'daily' + String(index).padStart(4, '0');
    const inserted = await insertPasteLinkUsageIfBelowLimit(database, USER_ID, id, Date.now() + index);
    assert.ok(inserted, 'Daily usage fixtures should be accepted up to the configured quota.');
  }
  fullQuota = await readPasteLinkQuota(database, USER_ID);
  assert.equal(fullQuota.used, PASTE_LINK_DAILY_LIMIT);
  assert.equal(fullQuota.remaining, 0);
  assert.ok(fullQuota.resetAt > Date.now());

  const createCallsAtDailyLimit = createPasteCalls;
  const dailyLimited = await createRawLink('print("daily limit")', { title: 'daily.lua' });
  assert.equal(dailyLimited.status, 429);
  assert.equal((await dailyLimited.json()).code, 'daily_limit_reached');
  assert.equal(createPasteCalls, createCallsAtDailyLimit,
    'A full daily quota must be rejected before creating a Pastefy paste.');

  const afterWindow = await readPasteLinkQuota(database, USER_ID, Date.now() + DAY_MS + 1000);
  assert.equal(afterWindow.used, 0);
  assert.equal(afterWindow.remaining, PASTE_LINK_DAILY_LIMIT);

  const midnightDatabase = new FakeD1();
  const vietnamMidnightUtc = Date.UTC(2027, 0, 1, 17, 0, 0, 0);
  const beforeMidnightUtc = vietnamMidnightUtc - 1;
  for (let index = 0; index < 18; index += 1) {
    const inserted = await insertPasteLinkUsageIfBelowLimit(
      midnightDatabase, USER_ID, 'prevday' + String(index).padStart(3, '0'),
      beforeMidnightUtc - (17 - index)
    );
    assert.ok(inserted, 'Previous-day fixtures should fit under the 20-create quota.');
  }
  const beforeVietnamMidnight = await readPasteLinkQuota(midnightDatabase, USER_ID, beforeMidnightUtc);
  assert.equal(beforeVietnamMidnight.used, 18);
  assert.equal(beforeVietnamMidnight.remaining, 2);
  const afterVietnamMidnight = await readPasteLinkQuota(midnightDatabase, USER_ID, vietnamMidnightUtc);
  assert.equal(afterVietnamMidnight.used, 0,
    'The quota must renew exactly at 00:00 Asia/Ho_Chi_Minh, regardless of when yesterday\'s links were created.');
  assert.equal(afterVietnamMidnight.remaining, PASTE_LINK_DAILY_LIMIT);
  assert.equal(afterVietnamMidnight.resetAt, vietnamMidnightUtc + DAY_MS);
  for (let index = 0; index < PASTE_LINK_DAILY_LIMIT; index += 1) {
    const inserted = await insertPasteLinkUsageIfBelowLimit(
      midnightDatabase, USER_ID, 'newday' + String(index).padStart(3, '0'), vietnamMidnightUtc + index
    );
    assert.ok(inserted, 'A fresh Vietnam calendar day must grant all 20 creates again.');
  }
  const twentyFirst = await insertPasteLinkUsageIfBelowLimit(
    midnightDatabase, USER_ID, 'newday_over_limit', vietnamMidnightUtc + 50
  );
  assert.equal(twentyFirst, null, 'The renewed quota must still enforce the 20-create daily cap.');

  const migrationDatabase = new FakeD1();
  const migrationNow = Date.now();
  migrationDatabase.history.push(
    {
      discord_user_id: USER_ID,
      paste_id: 'legacy_recent',
      raw_url: 'https://pastefy.app/legacy_recent/raw',
      title: 'legacy_recent.lua',
      content_sha256: 'a'.repeat(64),
      created_at: migrationNow - 1000
    },
    {
      discord_user_id: USER_ID,
      paste_id: 'legacy_old',
      raw_url: 'https://pastefy.app/legacy_old/raw',
      title: 'legacy_old.lua',
      content_sha256: 'b'.repeat(64),
      created_at: migrationNow - DAY_MS - 1000
    }
  );
  const migratedQuota = await readPasteLinkQuota(migrationDatabase, USER_ID, migrationNow);
  assert.equal(migratedQuota.used, 1,
    'Existing links created during the current Vietnam calendar day must be backfilled into daily usage.');
  assert.equal(migratedQuota.history.used, 2);
  await migrationDatabase.prepare(
    'DELETE FROM paste_link_history WHERE discord_user_id = ?1 AND paste_id = ?2'
  ).bind(USER_ID, 'legacy_recent').run();
  const afterLegacyDelete = await readPasteLinkQuota(migrationDatabase, USER_ID, migrationNow);
  assert.equal(afterLegacyDelete.used, 1,
    'Deleting a legacy history row after migration must not refund its daily creation.');
  process.stdout.write('PASS 20 daily creates, 100-entry history, duplicate handling, no-CAPTCHA APIs, single/bulk delete without quota refunds.\n');
} finally {
  globalThis.fetch = originalFetch;
}
