import acceleratorWasm from '../_lib/backend/accelerator.wasm';
import { getMaxSourceBytes } from '../_lib/web-limits.js';
import { obfuscateLua } from '../_lib/backend/obfuscator.js';
import { TURNSTILE_ACTION, isTurnstileConfigured, verifyTurnstileToken } from '../_lib/turnstile.js';
import { createObfuscationGate, createRateLimiter } from '../_lib/obfuscate-gate.js';
import { getDiscordSession } from '../_lib/discord-auth.js';

const encoder = new TextEncoder();
const HARD_MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_REQUEST_BYTES = HARD_MAX_SOURCE_BYTES * 6 + 8192;
const MAX_JOBS_PER_MINUTE_PER_USER = 12;
const MAX_JOBS_PER_MINUTE_PER_IP = 36;
const MAX_QUEUED_JOBS = 3;
const rateLimiter = createRateLimiter();
const jobGate = createObfuscationGate({ maxActive: 1, maxQueued: MAX_QUEUED_JOBS });

export async function onRequestPost({ request, env = {} }) {
  const MAX_SOURCE_BYTES = Math.min(HARD_MAX_SOURCE_BYTES, getMaxSourceBytes(env));
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get('origin');
  if (!origin || origin !== requestOrigin) return json({ error: 'Invalid request origin.' }, 403);

  const session = await getDiscordSession(request, env.AUTH_SESSION_SECRET);
  if (!session || !session.user || !session.user.id) {
    return json({ error: 'Sign in with Discord to use the editor.', code: 'login_required' }, 401);
  }
  if (!isTurnstileConfigured(env)) {
    return json({ error: 'Security verification is not configured on the server.', code: 'verification_unavailable' }, 503);
  }

  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (!rateLimiter.consume('ip:' + clientIp, MAX_JOBS_PER_MINUTE_PER_IP)) {
    return json({ error: 'Too many requests from this network. Please try again shortly.', code: 'rate_limited' }, 429, { 'Retry-After': '60' });
  }
  if (!rateLimiter.consume('user:' + session.user.id, MAX_JOBS_PER_MINUTE_PER_USER)) {
    return json({ error: 'You have started too many obfuscation jobs. Please slow down for a moment.', code: 'rate_limited' }, 429, { 'Retry-After': '60' });
  }

  const verificationToken = String(request.headers.get('X-Turnstile-Token') || '');
  if (!verificationToken || verificationToken.length > 2048) {
    return json({ error: 'A fresh Cloudflare verification token is required.', code: 'verification_required' }, 403);
  }
  try {
    const verification = await verifyTurnstileToken({
      token: verificationToken,
      secret: env.TURNSTILE_SECRET_KEY,
      hostname: new URL(request.url).hostname,
      remoteIp: clientIp === 'unknown' ? '' : clientIp,
      action: TURNSTILE_ACTION
    });
    if (!verification.ok) {
      return json({ error: 'Cloudflare verification was rejected. Please retry.', code: 'verification_failed' }, 403);
    }
  } catch {
    return json({ error: 'Cloudflare verification is temporarily unavailable.', code: 'verification_unavailable' }, 502);
  }

  if ((request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'Content-Type must be application/json.' }, 415);
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_REQUEST_BYTES) return json({ error: 'Request exceeds the size limit.' }, 413);

  let body;
  try {
    const raw = await readBoundedText(request, MAX_REQUEST_BYTES);
    body = JSON.parse(raw);
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 400;
    return json({ error: status === 413 ? error.message : 'The submitted JSON is invalid.' }, status);
  }

  const source = body && body.source;
  if (typeof source !== 'string' || !source.trim()) return json({ error: 'The source is empty or invalid.' }, 400);

  const sourceBytes = encoder.encode(source);
  if (sourceBytes.byteLength > MAX_SOURCE_BYTES) {
    return json({ error: `Source exceeds the size limit ${MAX_SOURCE_BYTES.toLocaleString('en-US')} bytes.` }, 413);
  }

  const language = String(body.language || 'auto').trim().toLowerCase();
  const allowedLanguages = new Set(['auto', 'lua', 'lua51', 'lua5.1', 'lua5x', 'lua5.x', '5.x', 'lua5', 'luau', 'roblox']);
  if (!allowedLanguages.has(language)) return json({ error: 'Language must be Auto, Lua 5.x, or Luau.' }, 400);

  const reservation = jobGate.reserve();
  if (!reservation) {
    return json({
      error: 'The short processing queue is full. Please wait for one job to finish and retry.',
      code: 'queue_full',
      maximumQueue: MAX_QUEUED_JOBS
    }, 429, { 'Retry-After': '5' });
  }

  const startedAt = performance.now();
  let cancelled = false;
  let finished = false;
  let acquired = false;
  const stream = new ReadableStream({
    start(controller) {
      const send = (event, data) => {
        if (cancelled || finished) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const run = async () => {
        try {
          if (!(acceleratorWasm instanceof WebAssembly.Module)) {
            throw new Error('Could not load the Thodev WebAssembly accelerator.');
          }

          send('queued', { position: reservation.position, maximumQueue: MAX_QUEUED_JOBS });
          const admitted = await reservation.ready;
          if (!admitted || cancelled) return;
          acquired = true;
          if (reservation.position > 1) send('queued', { position: 1, maximumQueue: MAX_QUEUED_JOBS });
          const output = await obfuscateLua(source, {
            runtimeProtection: true,
            language,
            onProgress(progress) {
              if (cancelled) throw new Error('The client disconnected.');
              const value = Math.max(0, Math.min(100, Number(progress) || 0));
              send('progress', { progress: value, stage: progressStage(value) });
            }
          });

          if (cancelled) return;
          if (typeof output !== 'string' || output.length === 0) throw new Error('Could not create the output.');
          const outputBytes = encoder.encode(output);
          send('result', {
            output,
            sourceBytes: sourceBytes.byteLength,
            outputBytes: outputBytes.byteLength,
            processingMs: performance.now() - startedAt
          });
        } catch (error) {
          if (!cancelled) {
            send('error', {
              error: error && error.message ? error.message : 'Could not obfuscate the source.',
              line: Number.isInteger(error && error.line) ? error.line : null,
              column: Number.isInteger(error && error.column) ? error.column : null,
              dialect: error && typeof error.dialect === 'string' ? error.dialect : language
            });
          }
        } finally {
          finished = true;
          if (acquired) reservation.release();
          else reservation.cancel();
          if (!cancelled) {
            try { controller.close(); } catch {}
          }
        }
      };

      void run();
    },
    cancel() {
      cancelled = true;
      reservation.cancel();
    }
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'X-Accel-Buffering': 'no'
    }
  });
}

export function onRequestGet() {
  return json({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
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
        const error = new Error('Request exceeds the size limit.');
        error.status = 413;
        throw error;
      }
      chunks.push(part.value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function progressStage(progress) {
  if (progress >= 90) return 'Finalizing runtime';
  if (progress >= 80) return 'Verifying payload';
  if (progress >= 70) return 'Encrypting payload';
  if (progress >= 66) return 'Preparing build keys';
  if (progress >= 58) return 'Optimizing virtual machine';
  if (progress >= 38) return 'Compiling bytecode';
  if (progress >= 20) return 'Parsing source';
  return 'Reading source';
}

function json(data, status, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      ...extraHeaders
    }
  });
}
