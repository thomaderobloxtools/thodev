import { getDiscordSession } from '../../_lib/discord-auth.js';
import {
  PASTE_LINK_DAILY_LIMIT,
  PASTE_LINK_HISTORY_LIMIT,
  insertPasteLinkHistoryIfBelowLimit,
  insertPasteLinkUsageIfBelowLimit,
  quotaSnapshot,
  readPasteLinkQuota,
  ensurePasteLinkHistorySchema
} from '../../_lib/paste-link-quota.js';

const encoder = new TextEncoder();
const PASTEFY_CREATE_URL = 'https://pastefy.app/api/v2/paste';
const PASTEFY_BASE_URL = 'https://pastefy.app';
const MAX_TITLE_LENGTH = 100;
const MAX_CONTENT_BYTES = 24 * 1024 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_PER_USER = 10;
const rateBuckets = new Map();

export async function onRequestPost({ request, env = {} }) {
  const url = new URL(request.url);
  if (request.headers.get('Origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);

  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  if (!session || !session.user || !session.user.id) {
    return json({ error: 'Sign in with Discord to continue.', code: 'login_required' }, 401);
  }

  const apiKey = String(env.KEY_PASTEFY || '').trim();
  if (!apiKey) return json({ error: 'Pastefy API is not configured on the server.', code: 'pastefy_not_configured' }, 503);
  if (!env.PASTE_QUOTA_DB) return json({ error: 'Raw link quota storage is not configured.', code: 'quota_storage_unavailable' }, 503);
  if (!consumeUserRateLimit('user:' + session.user.id, RATE_LIMIT_PER_USER)) {
    return json({ error: 'Too many raw-link requests. Please slow down and try again shortly.', code: 'rate_limited' }, 429, { 'Retry-After': '60' });
  }

  if ((request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'text/plain') {
    return json({ error: 'Content-Type must be text/plain.' }, 415);
  }

  let content;
  try {
    content = await readTextBody(request, MAX_CONTENT_BYTES);
  } catch (error) {
    return json({ error: error.status === 413 ? error.message : 'The raw link request is invalid UTF-8.' }, error.status || 400);
  }
  if (!content.length) return json({ error: 'There is no obfuscated output to publish.' }, 400);
  const contentBytes = encoder.encode(content).byteLength;
  if (contentBytes > MAX_CONTENT_BYTES) return json({ error: 'The output is too large for a Pastefy raw link.' }, 413);

  let requestedTitle = request.headers.get('X-Paste-Title') || 'obfuscated.lua';
  try {
    requestedTitle = decodeURIComponent(requestedTitle);
  } catch {
    return json({ error: 'The raw link title header is invalid.' }, 400);
  }
  const title = normalizeTitle(requestedTitle);

  let contentHash;
  let currentQuota;
  let previous;
  try {
    contentHash = await sha256Hex(content);
    await ensurePasteLinkHistorySchema(env.PASTE_QUOTA_DB);
    previous = await env.PASTE_QUOTA_DB.prepare(
      'SELECT title, raw_url, created_at FROM paste_link_history WHERE discord_user_id = ?1 AND content_sha256 = ?2 ORDER BY created_at DESC LIMIT 1'
    ).bind(session.user.id, contentHash).first();
    currentQuota = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id);
  } catch {
    return json({ error: 'Could not initialize raw-link quota and history in D1.' }, 503);
  }

  if (previous && request.headers.get('X-Allow-Duplicate') !== 'true') {
    return json({
      error: 'A raw link already exists for this exact output.',
      code: 'duplicate_output',
      previous: {
        title: String(previous.title || 'obfuscated.lua'),
        url: String(previous.raw_url || ''),
        createdAt: Number(previous.created_at) || 0
      },
      quota: publicQuota(currentQuota)
    }, 409);
  }

  if (!currentQuota.canGenerate) {
    return json({
      error: `You have reached the daily raw-link limit (${PASTE_LINK_DAILY_LIMIT}/${PASTE_LINK_DAILY_LIMIT}). It resets after 24 hours from your oldest creation.`,
      code: 'daily_limit_reached',
      quota: publicQuota(currentQuota)
    }, 429);
  }

  if (!currentQuota.history.canSave) {
    return json({
      error: `Your raw-link history is full (${PASTE_LINK_HISTORY_LIMIT}/${PASTE_LINK_HISTORY_LIMIT}). Delete saved links to make room in history.`,
      code: 'history_limit_reached',
      quota: publicQuota(currentQuota)
    }, 409);
  }

  let pastePayload;
  let pasteResponse;
  try {
    pasteResponse = await fetchWithTimeout(PASTEFY_CREATE_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        type: 'PASTE',
        title,
        content,
        encrypted: false,
        visibility: 'UNLISTED'
      })
    }, 20000);
    pastePayload = await pasteResponse.json();
  } catch {
    return json({ error: 'Pastefy could not be reached. Your daily quota was not used.', code: 'pastefy_unavailable' }, 502);
  }

  if (!pasteResponse.ok || !pastePayload || pastePayload.success === false || !pastePayload.paste) {
    const message = pastePayload && typeof pastePayload.message === 'string'
      ? pastePayload.message.slice(0, 220)
      : 'Pastefy rejected the request.';
    return json({ error: message + ' Your daily quota was not used.', code: 'pastefy_rejected' }, 502);
  }

  const paste = pastePayload.paste;
  const pasteId = String(paste.id || '');
  const rawUrl = normalizeRawUrl(paste.raw_url, pasteId);
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(pasteId) || !rawUrl) {
    const removed = await deletePaste(apiKey, pasteId);
    return json({
      error: removed
        ? 'Pastefy returned an invalid raw URL. The unusable paste was removed.'
        : 'Pastefy returned an invalid raw URL. The paste may still exist; no link was added to your account.',
      code: 'pastefy_invalid_response'
    }, 502);
  }

  const createdAt = Date.now();
  let historyInserted;
  try {
    historyInserted = await insertPasteLinkHistoryIfBelowLimit(
      env.PASTE_QUOTA_DB,
      session.user.id,
      pasteId,
      rawUrl,
      title,
      contentHash,
      createdAt
    );
  } catch {
    const removed = await deletePaste(apiKey, pasteId);
    return json({
      error: removed
        ? 'Could not save raw-link history. The new paste was removed and your daily quota was not used.'
        : 'Could not save raw-link history. The paste may still exist; your daily quota was not used.',
      code: 'history_write_failed'
    }, 503);
  }

  if (!historyInserted) {
    const removed = await deletePaste(apiKey, pasteId);
    const refreshed = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id).catch(() => currentQuota);
    return json({
      error: removed
        ? `Your raw-link history reached ${PASTE_LINK_HISTORY_LIMIT} saved links. The extra paste was removed; delete saved links before retrying.`
        : `Your raw-link history reached ${PASTE_LINK_HISTORY_LIMIT} saved links. The extra paste may still exist but was not added to history.`,
      code: 'history_limit_reached',
      quota: publicQuota(refreshed)
    }, 409);
  }

  let usageInserted;
  try {
    usageInserted = await insertPasteLinkUsageIfBelowLimit(
      env.PASTE_QUOTA_DB,
      session.user.id,
      pasteId,
      createdAt
    );
  } catch {
    await removeHistoryRecord(env.PASTE_QUOTA_DB, session.user.id, pasteId);
    const removed = await deletePaste(apiKey, pasteId);
    return json({
      error: removed
        ? 'Could not reserve your daily raw-link quota. The new paste was removed.'
        : 'Could not reserve your daily raw-link quota. The paste may still exist but was not added to your history.',
      code: 'quota_write_failed'
    }, 503);
  }

  if (!usageInserted) {
    await removeHistoryRecord(env.PASTE_QUOTA_DB, session.user.id, pasteId);
    const removed = await deletePaste(apiKey, pasteId);
    const refreshed = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id).catch(() => currentQuota);
    return json({
      error: removed
        ? `You have reached the daily raw-link limit (${PASTE_LINK_DAILY_LIMIT}/${PASTE_LINK_DAILY_LIMIT}). The extra paste was removed.`
        : `You have reached the daily raw-link limit (${PASTE_LINK_DAILY_LIMIT}/${PASTE_LINK_DAILY_LIMIT}). The extra paste may still exist but was not added to your history.`,
      code: 'daily_limit_reached',
      quota: publicQuota(refreshed)
    }, 429);
  }

  let updatedQuota;
  try {
    updatedQuota = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id);
  } catch {
    updatedQuota = quotaAfterCreate(currentQuota);
  }

  return json({
    ok: true,
    url: rawUrl,
    pasteId,
    quota: publicQuota(updatedQuota)
  }, 201);
}

function quotaAfterCreate(quota) {
  return quotaSnapshot(
    Math.min(PASTE_LINK_DAILY_LIMIT, Number(quota.used) + 1),
    Math.min(PASTE_LINK_HISTORY_LIMIT, Number(quota.history && quota.history.used) + 1),
    quota.resetAt ? Number(quota.resetAt) - 24 * 60 * 60 * 1000 : Date.now()
  );
}

function publicQuota(quota) {
  return {
    limit: quota.limit,
    used: quota.used,
    remaining: quota.remaining,
    resetAt: quota.resetAt,
    history: {
      limit: quota.history.limit,
      used: quota.history.used,
      remaining: quota.history.remaining
    }
  };
}

async function removeHistoryRecord(database, userId, pasteId) {
  try {
    await database.prepare(
      'DELETE FROM paste_link_history WHERE discord_user_id = ?1 AND paste_id = ?2'
    ).bind(String(userId), String(pasteId)).run();
  } catch {}
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function consumeUserRateLimit(userId, limit = RATE_LIMIT_PER_USER) {
  const now = Date.now();
  if (rateBuckets.size > 3000) {
    for (const [key, bucket] of rateBuckets) {
      if (now - bucket.startedAt >= RATE_WINDOW_MS) rateBuckets.delete(key);
    }
  }
  const key = String(userId);
  const current = rateBuckets.get(key);
  if (!current || now - current.startedAt >= RATE_WINDOW_MS || now < current.startedAt) {
    rateBuckets.set(key, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

function normalizeTitle(value) {
  const clean = String(value || 'obfuscated.lua')
    .replace(/[\r\n\u0000-\u001f]/g, ' ')
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim()
    .slice(0, MAX_TITLE_LENGTH);
  return clean || 'obfuscated.lua';
}

function normalizeRawUrl(value, pasteId) {
  try {
    const candidate = typeof value === 'string' && value.trim()
      ? new URL(value.trim(), PASTEFY_BASE_URL)
      : new URL('/' + encodeURIComponent(String(pasteId || '')) + '/raw', PASTEFY_BASE_URL);
    if (candidate.protocol !== 'https:' || candidate.hostname !== 'pastefy.app' ||
        candidate.username || candidate.password || candidate.search || candidate.hash ||
        !candidate.pathname.endsWith('/raw')) return null;
    return candidate.toString();
  } catch {
    return null;
  }
}

async function deletePaste(apiKey, pasteId) {
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(String(pasteId || ''))) return false;
  try {
    const response = await fetchWithTimeout(
      PASTEFY_CREATE_URL + '/' + encodeURIComponent(pasteId),
      { method: 'DELETE', headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' } },
      12000
    );
    return response.ok || response.status === 404 || response.status === 410;
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readTextBody(request, maximumBytes) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > maximumBytes) {
    const error = new Error('Request exceeds the size limit.');
    error.status = 413;
    throw error;
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        const error = new Error('Request exceeds the size limit.');
        error.status = 413;
        throw error;
      }
      chunks.push(part.value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function json(data, status, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      ...extraHeaders
    }
  });
}
