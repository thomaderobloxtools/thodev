import { getDiscordSession } from '../../_lib/discord-auth.js';
import { ensurePasteLinkHistorySchema, readPasteLinkQuota } from '../../_lib/paste-link-quota.js';
import {
  TURNSTILE_RAW_LINK_ACTION,
  isTurnstileConfigured,
  verifyTurnstileToken
} from '../../_lib/turnstile.js';

const PASTEFY_DELETE_BASE = 'https://pastefy.app/api/v2/paste/';
const MAX_BODY_BYTES = 4096;
const DELETE_BATCH_SIZE = 20;

export async function onRequestPost({ request, env = {} }) {
  const url = new URL(request.url);
  if (request.headers.get('Origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);
  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  if (!session || !session.user || !session.user.id) {
    return json({ error: 'Sign in with Discord to continue.', code: 'login_required' }, 401);
  }
  const apiKey = String(env.KEY_PASTEFY || '').trim();
  if (!apiKey) return json({ error: 'Pastefy API is not configured on the server.', code: 'pastefy_not_configured' }, 503);
  if (!env.PASTE_QUOTA_DB) return json({ error: 'Raw link history storage is not configured.', code: 'quota_storage_unavailable' }, 503);
  if (!isTurnstileConfigured(env)) return json({ error: 'Security verification is not configured on the server.' }, 503);

  const token = String(request.headers.get('X-Turnstile-Token') || '');
  if (!token || token.length > 2048) {
    return json({ error: 'A fresh Cloudflare verification token is required.', code: 'verification_required' }, 403);
  }
  try {
    const verification = await verifyTurnstileToken({
      token,
      secret: env.TURNSTILE_SECRET_KEY,
      hostname: url.hostname,
      remoteIp: request.headers.get('CF-Connecting-IP') || '',
      action: TURNSTILE_RAW_LINK_ACTION
    });
    if (!verification.ok) {
      return json({ error: 'Cloudflare verification was rejected. Please retry.', code: 'verification_failed' }, 403);
    }
  } catch {
    return json({ error: 'Cloudflare verification is temporarily unavailable.', code: 'verification_unavailable' }, 502);
  }

  if ((request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'Content-Type must be application/json.' }, 415);
  }
  let body;
  try {
    body = JSON.parse(await readBoundedText(request, MAX_BODY_BYTES));
  } catch (error) {
    return json({ error: error.status === 413 ? error.message : 'The delete request is invalid.' }, error.status || 400);
  }

  const deleteAll = body && body.all === true;
  const pasteId = String(body && body.pasteId || '');
  if (!deleteAll && !/^[A-Za-z0-9_-]{4,80}$/.test(pasteId)) {
    return json({ error: 'A valid Pastefy ID is required.' }, 400);
  }

  let rows;
  try {
    await ensurePasteLinkHistorySchema(env.PASTE_QUOTA_DB);
    if (deleteAll) {
      const result = await env.PASTE_QUOTA_DB.prepare(
        'SELECT paste_id FROM paste_link_history WHERE discord_user_id = ?1 ORDER BY created_at DESC LIMIT 100'
      ).bind(session.user.id).all();
      rows = result.results || [];
    } else {
      const row = await env.PASTE_QUOTA_DB.prepare(
        'SELECT paste_id FROM paste_link_history WHERE discord_user_id = ?1 AND paste_id = ?2 LIMIT 1'
      ).bind(session.user.id, pasteId).first();
      if (!row) {
        return json({ error: 'This raw link is no longer in your history.', code: 'history_item_not_found' }, 404);
      }
      rows = [row];
    }
  } catch {
    return json({ error: 'Could not load your raw-link history from D1.' }, 503);
  }

  let deleted = 0;
  let failed = 0;
  for (let offset = 0; offset < rows.length; offset += DELETE_BATCH_SIZE) {
    const batch = rows.slice(offset, offset + DELETE_BATCH_SIZE);
    const outcomes = await Promise.all(batch.map(async row => {
      const id = String(row.paste_id || '');
      if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) return false;
      const remoteDeleted = await deletePaste(apiKey, id);
      if (!remoteDeleted) return false;
      try {
        await env.PASTE_QUOTA_DB.prepare(
          'DELETE FROM paste_link_history WHERE discord_user_id = ?1 AND paste_id = ?2'
        ).bind(session.user.id, id).run();
        return true;
      } catch {
        return false;
      }
    }));
    deleted += outcomes.filter(Boolean).length;
    failed += outcomes.length - outcomes.filter(Boolean).length;
  }

  const quota = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id).catch(() => null);
  return json({
    ok: failed === 0,
    deleted,
    failed,
    quota: quota ? { limit: quota.limit, remaining: quota.remaining, resetAt: quota.resetAt } : null
  }, failed && !deleted ? 502 : 200);
}

async function deletePaste(apiKey, pasteId) {
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(String(pasteId || ''))) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(PASTEFY_DELETE_BASE + encodeURIComponent(pasteId), {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
      signal: controller.signal
    });
    return response.ok || response.status === 404 || response.status === 410;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function readBoundedText(request, maximumBytes) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > maximumBytes) {
    const error = new Error('The delete request is too large.');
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
        const error = new Error('The delete request is too large.');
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
