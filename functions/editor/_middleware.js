import { getDiscordSession } from '../_lib/discord-auth.js';

export async function onRequest({ request, env = {}, next }) {
  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  if (session) {
    const response = await next();
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
    headers.set('Pragma', 'no-cache');
    headers.set('Expires', '0');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }

  const url = new URL(request.url);
  const returnPath = url.pathname + url.search;
  const loginUrl = new URL('/', url.origin);
  loginUrl.searchParams.set('login', 'required');
  loginUrl.searchParams.set('next', returnPath);

  return new Response(null, {
    status: 302,
    headers: {
      Location: loginUrl.toString(),
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
