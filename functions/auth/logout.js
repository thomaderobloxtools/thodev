import { clearDiscordSessionCookie } from '../_lib/discord-auth.js';

export async function onRequestPost({ request }) {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== new URL(request.url).origin) {
    return json({ error: 'Origin không hợp lệ.' }, 403);
  }
  return json({ ok: true }, 200, { 'Set-Cookie': clearDiscordSessionCookie() });
}

export function onRequestGet() {
  return json({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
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
