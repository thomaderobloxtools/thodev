import {
  clearOAuthStateCookie,
  createDiscordSessionCookie,
  getDiscordOAuthConfig,
  sanitizeReturnPath,
  verifyOAuthStateCookie
} from '../../_lib/discord-auth.js';

const DISCORD_TOKEN_URL = 'https://discord.com/api/v10/oauth2/token';
const DISCORD_USER_URL = 'https://discord.com/api/v10/users/@me';

export async function onRequestGet({ request, env = {} }) {
  const url = new URL(request.url);
  const config = getDiscordOAuthConfig(env, request.url);
  if (!config) return redirect(url.origin, '/?login_error=oauth_not_configured');

  const returnedState = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  const issuer = url.searchParams.get('iss') || '';
  const state = await verifyOAuthStateCookie(request, returnedState, config.sessionSecret);
  if (!state || !code || issuer !== 'https://discord.com') {
    return redirect(url.origin, '/?login_error=oauth_invalid_state', [clearOAuthStateCookie()]);
  }
  if (code.length > 2048) {
    return redirect(url.origin, '/?login_error=oauth_invalid_code', [clearOAuthStateCookie()]);
  }

  let user;
  try {
    const tokenResponse = await fetchWithTimeout(DISCORD_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: 'authorization_code',
        code,
        code_verifier: state.codeVerifier,
        redirect_uri: config.redirectUri
      }).toString()
    }, 10000);
    if (!tokenResponse.ok) return redirect(url.origin, '/?login_error=oauth_exchange_failed', [clearOAuthStateCookie()]);
    const token = await tokenResponse.json();
    if (!token || typeof token.access_token !== 'string' || token.token_type !== 'Bearer') {
      return redirect(url.origin, '/?login_error=oauth_exchange_failed', [clearOAuthStateCookie()]);
    }

    const userResponse = await fetchWithTimeout(DISCORD_USER_URL, {
      headers: { Authorization: 'Bearer ' + token.access_token }
    }, 10000);
    if (!userResponse.ok) return redirect(url.origin, '/?login_error=oauth_user_failed', [clearOAuthStateCookie()]);
    user = await userResponse.json();
  } catch {
    return redirect(url.origin, '/?login_error=oauth_service_unavailable', [clearOAuthStateCookie()]);
  }

  let sessionCookie;
  try {
    sessionCookie = await createDiscordSessionCookie(user, url.hostname, config.sessionSecret);
  } catch {
    return redirect(url.origin, '/?login_error=oauth_user_invalid', [clearOAuthStateCookie()]);
  }
  const nextPath = sanitizeReturnPath(state.next);
  const headers = new Headers({
    Location: new URL(nextPath, url.origin).toString(),
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  });
  headers.append('Set-Cookie', clearOAuthStateCookie());
  headers.append('Set-Cookie', sessionCookie);
  return new Response(null, { status: 302, headers });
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

function redirect(origin, path, cookies = []) {
  const headers = new Headers({
    Location: new URL(path, origin).toString(),
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 302, headers });
}
