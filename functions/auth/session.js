import { getDiscordOAuthConfig, getDiscordSession } from '../_lib/discord-auth.js';

export async function onRequestGet({ request, env = {} }) {
  const config = getDiscordOAuthConfig(env, request.url);
  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  const user = session && session.user;
  const defaultAvatarIndex = user ? Number((BigInt(user.id) >> 22n) % 6n) : 0;
  const avatarUrl = user
    ? (user.avatar
      ? 'https://cdn.discordapp.com/avatars/' + user.id + '/' + user.avatar + '.png?size=64'
      : 'https://cdn.discordapp.com/embed/avatars/' + defaultAvatarIndex + '.png')
    : null;
  return json({
    authenticated: !!user,
    loginEnabled: !!config,
    user: user ? {
      id: user.id,
      username: user.username,
      globalName: user.globalName,
      avatarUrl
    } : null
  });
}

function json(data) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin'
    }
  });
}
