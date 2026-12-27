import { getDiscordSession } from '../../_lib/discord-auth.js';
import { readPasteLinkQuota } from '../../_lib/paste-link-quota.js';

export async function onRequestGet({ request, env = {} }) {
  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  if (!session) return json({ error: 'Sign in with Discord to continue.', code: 'login_required' }, 401);
  if (!env.PASTE_QUOTA_DB) return json({ error: 'Raw link quota storage is not configured.', code: 'quota_storage_unavailable' }, 503);

  try {
    const quota = await readPasteLinkQuota(env.PASTE_QUOTA_DB, session.user.id);
    return json(quota, 200);
  } catch {
    return json({ error: 'Could not load your raw link quota.', code: 'quota_read_failed' }, 503);
  }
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
