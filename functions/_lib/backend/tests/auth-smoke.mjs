import assert from 'node:assert/strict';
import {
  clearDiscordSessionCookie,
  createDiscordSessionCookie,
  createOAuthStateCookie,
  getDiscordOAuthConfig,
  getDiscordSession,
  sanitizeReturnPath,
  verifyOAuthStateCookie
} from '../../discord-auth.js';

const secret = 'auth-session-test-secret-value-with-at-least-32-characters';
const origin = 'https://thodev.site';
const now = 1_800_000_000_000;
const env = {
  DISCORD_CLIENT_ID: '123456789012345678',
  DISCORD_CLIENT_SECRET: 'test-client-secret',
  DISCORD_REDIRECT_URI: 'https://thodev.site/auth/discord/callback',
  AUTH_SESSION_SECRET: secret
};
assert.ok(getDiscordOAuthConfig(env, origin + '/auth/discord'));
assert.equal(getDiscordOAuthConfig({ ...env, DISCORD_REDIRECT_URI: 'https://evil.example/callback' }, origin + '/auth/discord'), null);

assert.equal(sanitizeReturnPath('/editor/'), '/editor/');
assert.equal(sanitizeReturnPath('//evil.example/'), '/editor/');
assert.equal(sanitizeReturnPath('https://evil.example/'), '/editor/');
assert.equal(sanitizeReturnPath('/\\\\evil.example/'), '/editor/');

const state = await createOAuthStateCookie({
  nextPath: '/editor/?from=login',
  hostname: 'thodev.site',
  secret,
  now
});
const stateCookie = state.cookie.split(';')[0];
const callbackRequest = new Request(origin + '/auth/discord/callback?state=' + encodeURIComponent(state.state) + '&iss=https%3A%2F%2Fdiscord.com', {
  headers: { Cookie: stateCookie }
});
const validState = await verifyOAuthStateCookie(callbackRequest, state.state, secret, now + 1000);
assert.equal(validState.next, '/editor/?from=login');
assert.equal(typeof validState.codeVerifier, 'string');
assert.ok(validState.codeVerifier.length >= 43);
const expectedChallenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(validState.codeVerifier))).toString('base64url');
assert.equal(expectedChallenge.length, 43);
assert.equal(await verifyOAuthStateCookie(callbackRequest, 'wrong-state', secret, now + 1000), null);
assert.equal(await verifyOAuthStateCookie(callbackRequest, state.state, 'wrong-secret-value-'.padEnd(48, 'x'), now + 1000), null);
assert.equal(await verifyOAuthStateCookie(callbackRequest, state.state, secret, now + 11 * 60 * 1000), null);

const user = { id: '123456789012345678', username: 'thodev', global_name: 'Tho Dev', avatar: 'abcDEF123' };
const sessionCookie = await createDiscordSessionCookie(user, 'thodev.site', secret, now);
const request = new Request(origin + '/api/obfuscate', {
  headers: { Cookie: sessionCookie.split(';')[0] }
});
const session = await getDiscordSession(request, secret, now + 1000);
assert.equal(session.user.id, user.id);
assert.equal(session.user.username, user.username);
assert.equal(session.user.globalName, user.global_name);
assert.equal(await getDiscordSession(request, secret, now + 31 * 24 * 60 * 60 * 1000), null);

const tampered = new Request(origin + '/api/obfuscate', {
  headers: { Cookie: sessionCookie.split(';')[0].replace(/.$/, 'x') }
});
assert.equal(await getDiscordSession(tampered, secret, now + 1000), null);

const otherHost = new Request('https://attacker.example/api/obfuscate', {
  headers: { Cookie: sessionCookie.split(';')[0] }
});
assert.equal(await getDiscordSession(otherHost, secret, now + 1000), null);
assert.match(clearDiscordSessionCookie(), /HttpOnly; SameSite=Lax/);

process.stdout.write('PASS Discord OAuth state, signed session, expiry, host binding and open-redirect checks\n');
