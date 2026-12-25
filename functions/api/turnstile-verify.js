import {
  createVerificationCookie,
  createVerificationGrant,
  isTurnstileConfigured,
  verifyTurnstileToken
} from '../_lib/turnstile.js';
import { getDiscordSession } from '../_lib/discord-auth.js';

const MAX_BODY_BYTES = 4096;

export async function onRequestPost({ request, env = {} }) {
  const url = new URL(request.url);
  if (request.headers.get('Origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);
  if (!(await getDiscordSession(request, env.AUTH_SESSION_SECRET))) return json({ error: 'Sign in with Discord to continue.' }, 401);
  if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'Content-Type must be application/json.' }, 415);
  }
  if (!isTurnstileConfigured(env)) return json({ error: 'Security verification is not configured on the server.' }, 503);

  let body;
  try {
    const raw = await readBoundedText(request, MAX_BODY_BYTES);
    body = JSON.parse(raw);
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 400;
    return json({ error: status === 413 ? error.message : 'The verification request is invalid.' }, status);
  }

  const token = body && body.token;
  if (typeof token !== 'string' || !token || token.length > 2048) {
    return json({ error: 'A valid verification token was not received.' }, 400);
  }

  let result;
  try {
    result = await verifyTurnstileToken({
      token,
      secret: env.TURNSTILE_SECRET_KEY,
      hostname: url.hostname,
      remoteIp: request.headers.get('CF-Connecting-IP') || ''
    });
  } catch {
    return json({ error: 'Could not reach the verification service. Please try again.' }, 502);
  }
  if (!result.ok) return json({ error: 'Verification was unsuccessful. Please try again.' }, 400);

  const grant = await createVerificationGrant(url.hostname, env.TURNSTILE_SECRET_KEY);
  return json({ ok: true, expiresAt: Date.now() + 2 * 60 * 60 * 1000 }, 200, {
    'Set-Cookie': createVerificationCookie(grant)
  });
}

async function readBoundedText(request, maximumBytes) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        const error = new Error('The verification request is too large.');
        error.status = 413;
        throw error;
      }
      chunks.push(part.value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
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
