import {
  createOAuthStateCookie,
  getDiscordOAuthConfig,
  sanitizeReturnPath
} from '../_lib/discord-auth.js';

export async function onRequestGet({ request, env = {} }) {
  const url = new URL(request.url);
  const config = getDiscordOAuthConfig(env, request.url);
  if (!config) return Response.redirect(new URL('/?login_error=oauth_not_configured', url.origin), 302);

  const stateData = await createOAuthStateCookie({
    nextPath: url.searchParams.get('next') || '/editor/',
    hostname: url.hostname,
    secret: config.sessionSecret
  });
  const authorize = new URL('https://discord.com/oauth2/authorize');
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_id', config.clientId);
  authorize.searchParams.set('scope', 'identify');
  authorize.searchParams.set('redirect_uri', config.redirectUri);
  authorize.searchParams.set('state', stateData.state);
  authorize.searchParams.set('code_challenge', stateData.codeChallenge);
  authorize.searchParams.set('code_challenge_method', 'S256');

  return new Response(null, {
    status: 302,
    headers: {
      Location: authorize.toString(),
      'Set-Cookie': stateData.cookie,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
