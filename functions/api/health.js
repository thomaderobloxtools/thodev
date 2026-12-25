import { getMaxSourceBytes } from '../_lib/web-limits.js';
import { getDiscordSession } from '../_lib/discord-auth.js';

export async function onRequestGet({ request, env = {} }) {
  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  if (!session) return json({ ok: false, authenticated: false, error: 'Login required.' }, 401);
  return json({
    ok: true,
    authenticated: true,
    service: 'thodev-obfuscator',
    runtime: 'cloudflare-pages-functions',
    maxSourceBytes: getMaxSourceBytes(env),
    maxConcurrentJobsPerIsolate: 1
  }, 200);
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin'
    }
  });
}
