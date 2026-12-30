import { getDiscordSession } from '../../_lib/discord-auth.js';
import { readPasteLinkQuota, ensurePasteLinkHistorySchema } from '../../_lib/paste-link-quota.js';

import { PASTE_LINK_HISTORY_LIMIT } from '../../_lib/paste-link-quota.js';

const HISTORY_LIMIT = PASTE_LINK_HISTORY_LIMIT;

export async function onRequestGet({ request, env = {} }) {
  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  if (!session) return json({ error: 'Sign in with Discord to continue.', code: 'login_required' }, 401);
  if (!env.PASTE_QUOTA_DB) return json({ error: 'Raw link quota storage is not configured.', code: 'quota_storage_unavailable' }, 503);

  const url = new URL(request.url);
  const hash = url.searchParams.get('hash');
  if (hash !== null) {
    if (!/^[a-f0-9]{64}$/i.test(hash)) return json({ error: 'Invalid output fingerprint.' }, 400);
    try {
      await ensurePasteLinkHistorySchema(env.PASTE_QUOTA_DB);
      const row = await env.PASTE_QUOTA_DB.prepare(
        'SELECT paste_id, title, raw_url, created_at FROM paste_link_history WHERE discord_user_id = ?1 AND content_sha256 = ?2 ORDER BY created_at DESC LIMIT 1'
      ).bind(session.user.id, hash.toLowerCase()).first();
      return json({ duplicate: row ? publicHistoryItem(row) : null }, 200);
    } catch {
      return json({ error: 'Could not initialize raw-link history in D1. Check that PASTE_QUOTA_DB is bound to the existing quota database.' }, 503);
    }
  }

  if (url.searchParams.get('history') === '1') {
    try {
      await ensurePasteLinkHistorySchema(env.PASTE_QUOTA_DB);
      const result = await env.PASTE_QUOTA_DB.prepare(
        'SELECT paste_id, title, raw_url, created_at FROM paste_link_history WHERE discord_user_id = ?1 ORDER BY created_at DESC LIMIT ?2'
      ).bind(session.user.id, HISTORY_LIMIT).all();
      const quota = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id);
      return json({
        items: (result.results || []).map(publicHistoryItem),
        quota: { limit: quota.limit, remaining: quota.remaining, resetAt: quota.resetAt }
      }, 200);
    } catch {
      return json({ error: 'Could not initialize raw-link history in D1. Check that PASTE_QUOTA_DB is bound to the existing quota database.' }, 503);
    }
  }

  try {
    const quota = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id);
    // The UI only needs these three public fields. Enforcement remains entirely server-side.
    return json({
      limit: quota.limit,
      remaining: quota.remaining,
      resetAt: quota.resetAt
    }, 200);
  } catch {
    return json({ error: 'Could not load your raw link quota.', code: 'quota_read_failed' }, 503);
  }
}

function publicHistoryItem(row) {
  return {
    pasteId: String(row.paste_id || ''),
    title: String(row.title || 'obfuscated.lua').slice(0, 100),
    url: String(row.raw_url || ''),
    createdAt: Number(row.created_at) || 0
  };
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
