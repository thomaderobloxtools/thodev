const encoder = new TextEncoder();
const SESSION_COOKIE = 'tdev_discord_session';
const STATE_COOKIE = 'tdev_discord_oauth_state';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const STATE_TTL_SECONDS = 10 * 60;

export function getDiscordOAuthConfig(env = {}, requestUrl = 'https://thodev.site/') {
  const origin = new URL(requestUrl).origin;
  const redirectUri = String(env.DISCORD_REDIRECT_URI || new URL('/auth/discord/callback', origin).toString()).trim();
  let redirect;
  try {
    redirect = new URL(redirectUri);
  } catch {
    return null;
  }
  if (redirect.origin !== origin || redirect.pathname !== '/auth/discord/callback' || redirect.search || redirect.hash) return null;

  const config = {
    clientId: String(env.DISCORD_CLIENT_ID || '').trim(),
    clientSecret: String(env.DISCORD_CLIENT_SECRET || '').trim(),
    sessionSecret: String(env.AUTH_SESSION_SECRET || ''),
    redirectUri: redirect.toString()
  };
  if (!config.clientId || !config.clientSecret || config.sessionSecret.length < 32) return null;
  return config;
}

export async function createOAuthStateCookie({ nextPath, hostname, secret, now = Date.now() }) {
  const stateBytes = crypto.getRandomValues(new Uint8Array(32));
  const state = bytesToBase64Url(stateBytes);
  const verifier = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(48)));
  const challengeDigest = await crypto.subtle.digest('SHA-256', encoder.encode(verifier));
  const codeChallenge = bytesToBase64Url(new Uint8Array(challengeDigest));
  const payload = {
    state,
    verifier,
    host: String(hostname).toLowerCase(),
    next: sanitizeReturnPath(nextPath),
    exp: Math.floor(now / 1000) + STATE_TTL_SECONDS
  };
  const signed = await signPayload(payload, secret);
  return {
    state,
    codeChallenge,
    cookie: STATE_COOKIE + '=' + signed +
      '; Max-Age=' + STATE_TTL_SECONDS +
      '; Path=/auth/discord/callback; Secure; HttpOnly; SameSite=Lax'
  };
}

export async function verifyOAuthStateCookie(request, returnedState, secret, now = Date.now()) {
  const signed = readCookie(request.headers.get('Cookie') || '', STATE_COOKIE);
  const payload = await verifySignedPayload(signed, secret);
  if (!payload) return null;
  const nowSeconds = Math.floor(now / 1000);
  if (payload.host !== new URL(request.url).hostname.toLowerCase()) return null;
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= nowSeconds || payload.exp > nowSeconds + STATE_TTL_SECONDS + 30) return null;
  if (!constantTimeEqual(String(payload.state || ''), String(returnedState || ''))) return null;
  if (typeof payload.verifier !== 'string' || payload.verifier.length < 43 || payload.verifier.length > 128) return null;
  return { state: payload.state, codeVerifier: payload.verifier, next: sanitizeReturnPath(payload.next) };
}

export async function createDiscordSessionCookie(user, hostname, secret, now = Date.now()) {
  const normalized = normalizeDiscordUser(user);
  if (!normalized || !hostname || String(secret || '').length < 32) {
    throw new TypeError('Discord user or session configuration is invalid.');
  }
  const nowSeconds = Math.floor(now / 1000);
  const payload = {
    user: normalized,
    host: String(hostname).toLowerCase(),
    iat: nowSeconds,
    exp: nowSeconds + SESSION_TTL_SECONDS
  };
  const signed = await signPayload(payload, secret);
  return SESSION_COOKIE + '=' + signed +
    '; Max-Age=' + SESSION_TTL_SECONDS +
    '; Path=/; Secure; HttpOnly; SameSite=Lax';
}

export async function getDiscordSession(request, secret, now = Date.now()) {
  if (String(secret || '').length < 32) return null;
  const signed = readCookie(request.headers.get('Cookie') || '', SESSION_COOKIE);
  const payload = await verifySignedPayload(signed, secret);
  if (!payload) return null;
  const nowSeconds = Math.floor(now / 1000);
  if (payload.host !== new URL(request.url).hostname.toLowerCase()) return null;
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= nowSeconds) return null;
  if (!Number.isSafeInteger(payload.iat) || payload.iat > nowSeconds + 30 || payload.exp - payload.iat !== SESSION_TTL_SECONDS) return null;
  const user = normalizeDiscordUser(payload.user);
  if (!user) return null;
  return { user, expiresAt: payload.exp * 1000 };
}

export function clearDiscordSessionCookie() {
  return SESSION_COOKIE + '=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Secure; HttpOnly; SameSite=Lax';
}

export function clearOAuthStateCookie() {
  return STATE_COOKIE + '=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/auth/discord/callback; Secure; HttpOnly; SameSite=Lax';
}

export function sanitizeReturnPath(value) {
  const candidate = String(value || '/editor/').trim();
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\') || candidate.length > 512) return '/editor/';
  try {
    const parsed = new URL(candidate, 'https://thodev.invalid');
    if (parsed.origin !== 'https://thodev.invalid' || parsed.pathname.startsWith('/auth/')) return '/editor/';
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return '/editor/';
  }
}

function normalizeDiscordUser(user) {
  if (!user || !/^\d{17,20}$/.test(String(user.id || ''))) return null;
  const username = String(user.username || '').slice(0, 64);
  if (!username) return null;
  const rawGlobalName = typeof user.globalName === 'string' ? user.globalName : user.global_name;
  const globalName = typeof rawGlobalName === 'string' ? rawGlobalName.slice(0, 64) : null;
  const avatar = typeof user.avatar === 'string' && /^[A-Za-z0-9_]+$/.test(user.avatar) ? user.avatar : null;
  return { id: String(user.id), username, globalName, avatar };
}

async function signPayload(payload, secret) {
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(encoded));
  return encoded + '.' + bytesToBase64Url(new Uint8Array(signature));
}

async function verifySignedPayload(value, secret) {
  if (!secret || typeof value !== 'string' || value.length > 4096) return null;
  const parts = value.split('.');
  if (parts.length !== 2) return null;
  try {
    const key = await importHmacKey(secret, ['verify']);
    const valid = await crypto.subtle.verify('HMAC', key, base64UrlToBytes(parts[1]), encoder.encode(parts[0]));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

async function importHmacKey(secret, usages) {
  return crypto.subtle.importKey('raw', encoder.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, usages);
}

function readCookie(header, name) {
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return '';
}

function constantTimeEqual(left, right) {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) difference |= (a[index] || 0) ^ (b[index] || 0);
  return difference === 0;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlToBytes(value) {
  const base64 = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
