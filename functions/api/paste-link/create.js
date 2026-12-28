import { getDiscordSession } from '../../_lib/discord-auth.js';
import {
  PASTE_LINK_DAILY_LIMIT,
  consumePasteLinkQuota,
  quotaSnapshot,
  readPasteLinkQuota,
  ensurePasteLinkHistorySchema
} from '../../_lib/paste-link-quota.js';
import {
  TURNSTILE_RAW_LINK_ACTION,
  isTurnstileConfigured,
  verifyTurnstileToken
} from '../../_lib/turnstile.js';

const encoder = new TextEncoder();
const PASTEFY_CREATE_URL = 'https://pastefy.app/api/v2/paste';
const PASTEFY_BASE_URL = 'https://pastefy.app';
const MAX_TITLE_LENGTH = 100;
const MAX_CONTENT_BYTES = 24 * 1024 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_PER_USER = 20;
const rateBuckets = new Map();

export async function onRequestPost({ request, env = {} }) {
  const url = new URL(request.url);
  if (request.headers.get('Origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);

  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  if (!session) return json({ error: 'Sign in with Discord to continue.', code: 'login_required' }, 401);

  const apiKey = String(env.KEY_PASTEFY || '').trim();
  if (!apiKey) return json({ error: 'Pastefy API is not configured on the server.', code: 'pastefy_not_configured' }, 503);
  if (!env.PASTE_QUOTA_DB) return json({ error: 'Raw link quota storage is not configured.', code: 'quota_storage_unavailable' }, 503);
  if (!isTurnstileConfigured(env)) return json({ error: 'Security verification is not configured on the server.' }, 503);

  const token = String(request.headers.get('X-Turnstile-Token') || '');
  if (!token || token.length > 2048) {
    return json({ error: 'Complete the Cloudflare verification before creating a raw link.', code: 'verification_required' }, 403);
  }
  let verification;
  try {
    verification = await verifyTurnstileToken({
      token,
      secret: env.TURNSTILE_SECRET_KEY,
      hostname: url.hostname,
      remoteIp: request.headers.get('CF-Connecting-IP') || '',
      action: TURNSTILE_RAW_LINK_ACTION
    });
  } catch {
    return json({ error: 'Could not reach Cloudflare verification. Please try again.', code: 'verification_unavailable' }, 502);
  }
  if (!verification.ok) {
    return json({ error: 'Cloudflare verification failed or expired. Please verify again.', code: 'verification_failed' }, 403);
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

  if (!consumeUserRateLimit(session.user.id)) {
    return json({ error: 'Too many raw link requests. Please try again in one minute.', code: 'rate_limited' }, 429);
  }

  let contentHash;
  try {
    contentHash = await sha256Hex(content);
  } catch {
    return json({ error: 'Could not fingerprint the output safely.' }, 500);
  }

  let previous;
  let currentQuota;
  try {
    await ensurePasteLinkHistorySchema(env.PASTE_QUOTA_DB);
    previous = await env.PASTE_QUOTA_DB.prepare(
      'SELECT title, raw_url, created_at FROM paste_link_history WHERE discord_user_id = ?1 AND content_sha256 = ?2 ORDER BY created_at DESC LIMIT 1'
    ).bind(session.user.id, contentHash).first();
    currentQuota = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id);
  } catch {
    return json({ error: 'Could not initialize raw-link history in D1. Check that PASTE_QUOTA_DB is bound to the existing quota database.' }, 503);
  }

  if (previous && request.headers.get('X-Allow-Duplicate') !== 'true') {
    return json({
      error: 'A raw link already exists for this exact output.',
      code: 'duplicate_output',
      previous: {
        title: String(previous.title || 'obfuscated.lua'),
        url: String(previous.raw_url || ''),
        createdAt: Number(previous.created_at) || 0
      }
    }, 409);
  }

  if (!currentQuota.canGenerate) {
    return json({
      error: `You have used all ${PASTE_LINK_DAILY_LIMIT} raw links for today. The quota resets at 00:00 Vietnam time.`,
      code: 'quota_exhausted',
      quota: publicQuota(currentQuota)
    }, 429);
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
    return json({ error: 'Pastefy could not be reached. Your quota was not used.', code: 'pastefy_unavailable' }, 502);
  }

  if (!pasteResponse.ok || !pastePayload || pastePayload.success === false || !pastePayload.paste) {
    const message = pastePayload && typeof pastePayload.message === 'string'
      ? pastePayload.message.slice(0, 220)
      : 'Pastefy rejected the request.';
    return json({ error: message + ' Your quota was not used.', code: 'pastefy_rejected' }, 502);
  }

  const paste = pastePayload.paste;
  const pasteId = String(paste.id || '');
  const rawUrl = normalizeRawUrl(paste.raw_url, pasteId);
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(pasteId) || !rawUrl) {
    const removed = await deletePaste(apiKey, pasteId);
    return json({
      error: removed
        ? 'Pastefy returned an invalid raw URL. The unusable paste was removed.'
        : 'Pastefy returned an invalid raw URL. The paste may still exist; no quota was charged.',
      code: 'pastefy_invalid_response'
    }, 502);
  }

  // Store the history record before charging quota. If either database write fails,
  // remove the external paste and do not charge the user.
  try {
    await env.PASTE_QUOTA_DB.prepare(
      'INSERT INTO paste_link_history (discord_user_id, paste_id, raw_url, title, content_sha256, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
    ).bind(session.user.id, pasteId, rawUrl, title, contentHash, Date.now()).run();
  } catch {
    const removed = await deletePaste(apiKey, pasteId);
    return json({
      error: removed
        ? 'Could not save raw-link history. The new paste was removed and your quota was not charged.'
        : 'Could not save raw-link history. The paste may still exist; your quota was not charged.',
      code: 'history_write_failed'
    }, 503);
  }

  let consumed;
  try {
    consumed = await consumePasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id);
  } catch {
    await removeHistoryRecord(env.PASTE_QUOTA_DB, session.user.id, pasteId);
    const removed = await deletePaste(apiKey, pasteId);
    return json({
      error: removed
        ? 'Could not save your quota usage. The new paste was removed and your quota was not charged.'
        : 'Could not save your quota usage. The paste may still exist, but your quota was not charged.',
      code: 'quota_write_failed'
    }, 503);
  }

  if (!consumed) {
    await removeHistoryRecord(env.PASTE_QUOTA_DB, session.user.id, pasteId);
    const removed = await deletePaste(apiKey, pasteId);
    const refreshed = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id).catch(() => currentQuota);
    return json({
      error: removed
        ? 'Your raw link quota was used by another request. The extra paste was removed and no quota was charged.'
        : 'Your raw link quota was used by another request. The extra paste may still exist and no quota was charged.',
      code: 'quota_exhausted',
      quota: publicQuota(refreshed)
    }, 429);
  }

  return json({
    ok: true,
    url: rawUrl,
    pasteId,
    quota: publicQuota(quotaSnapshot(consumed))
  }, 201);
}

function publicQuota(quota) {
  return {
    limit: quota.limit,
    remaining: quota.remaining,
    resetAt: quota.resetAt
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

function consumeUserRateLimit(userId) {
  const now = Date.now();
  if (rateBuckets.size > 3000) {
    for (const [key, bucket] of rateBuckets) {
      if (now - bucket.startedAt >= RATE_WINDOW_MS) rateBuckets.delete(key);
    }
  }
  const key = String(userId);
  const current = rateBuckets.get(key);
  if (!current || now - current.startedAt >= RATE_WINDOW_MS) {
    rateBuckets.set(key, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= RATE_LIMIT_PER_USER) return false;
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
      8000
    );
    return response.ok;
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

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin'
    }
  });
}
