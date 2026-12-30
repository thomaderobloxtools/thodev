const encoder = new TextEncoder();
export const TURNSTILE_ACTION = 'thodev_obfuscate';
export const TURNSTILE_RAW_LINK_ACTION = 'thodev_raw_link';
export const VERIFICATION_TTL_SECONDS = 2 * 60 * 60;
const COOKIE_NAME = 'tdev_obf_verified';
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function isTurnstileConfigured(env = {}) {
  return Boolean(String(env.TURNSTILE_SECRET_KEY || '').trim() && String(env.TURNSTILE_SITE_KEY || '').trim());
}

export async function verifyTurnstileToken({ token, secret, hostname, remoteIp = '', action = TURNSTILE_ACTION, fetchImpl = (...args) => globalThis.fetch(...args) }) {
  const cleanToken = String(token || '');
  const cleanSecret = String(secret || '');
  if (!cleanToken || cleanToken.length > 2048 || !cleanSecret || !hostname) {
    return { ok: false, reason: 'invalid_input' };
  }
  const form = new URLSearchParams({ secret: cleanSecret, response: cleanToken });
  if (remoteIp) form.set('remoteip', remoteIp);
  const response = await fetchImpl(SITEVERIFY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString()
  });
  if (!response.ok) throw new Error('Turnstile verification endpoint returned an error.');
  const result = await response.json();
  const ok = result && result.success === true &&
    String(result.hostname || '').toLowerCase() === String(hostname).toLowerCase() &&
    result.action === action;
  return {
    ok,
    reason: ok ? null : 'verification_rejected',
    hostname: result && result.hostname || null,
    action: result && result.action || null
  };
}

export async function createVerificationGrant(hostname, secret, now = Date.now()) {
  if (!hostname || !secret) throw new Error('Missing verification grant parameters.');
  const payload = {
    exp: Math.floor(now / 1000) + VERIFICATION_TTL_SECONDS,
    host: String(hostname).toLowerCase(),
    nonce: bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))
  };
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(encodedPayload));
  return encodedPayload + '.' + bytesToBase64Url(new Uint8Array(signature));
}

export async function isVerificationGrantValid(request, secret, now = Date.now()) {
  if (!secret) return false;
  const grant = readCookie(request.headers.get('Cookie') || '', COOKIE_NAME);
  if (!grant) return false;
  const parts = grant.split('.');
  if (parts.length !== 2) return false;
  try {
    const signature = base64UrlToBytes(parts[1]);
    const key = await importHmacKey(secret, ['verify']);
    const validSignature = await crypto.subtle.verify('HMAC', key, signature, encoder.encode(parts[0]));
    if (!validSignature) return false;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
    const nowSeconds = Math.floor(now / 1000);
    if (!payload || payload.host !== new URL(request.url).hostname.toLowerCase()) return false;
    if (!Number.isSafeInteger(payload.exp) || payload.exp <= nowSeconds) return false;
    if (payload.exp > nowSeconds + VERIFICATION_TTL_SECONDS + 60) return false;
    return true;
  } catch {
    return false;
  }
}

export function createVerificationCookie(grant) {
  return COOKIE_NAME + '=' + grant +
    '; Max-Age=' + VERIFICATION_TTL_SECONDS +
    '; Path=/; Secure; HttpOnly; SameSite=Strict';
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
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
