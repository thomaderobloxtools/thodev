import acceleratorWasm from '../_lib/backend/accelerator.wasm';
import { getMaxSourceBytes } from '../_lib/web-limits.js';
import { obfuscateLua } from '../_lib/backend/obfuscator.js';
import { isTurnstileConfigured, isVerificationGrantValid } from '../_lib/turnstile.js';
import { getDiscordSession } from '../_lib/discord-auth.js';

const encoder = new TextEncoder();
const HARD_MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_REQUEST_BYTES = HARD_MAX_SOURCE_BYTES * 6 + 8192;
const MAX_JOBS_PER_MINUTE = 8;
const MAX_CONCURRENT_JOBS = 1;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map();
let activeJobs = 0;

export async function onRequestPost({ request, env = {} }) {
  const MAX_SOURCE_BYTES = Math.min(HARD_MAX_SOURCE_BYTES, getMaxSourceBytes(env));
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get('origin');
  if (!origin || origin !== requestOrigin) return json({ error: 'Origin không hợp lệ.' }, 403);

  if (!(await getDiscordSession(request, env.AUTH_SESSION_SECRET))) {
    return json({ error: 'Bạn cần đăng nhập Discord để sử dụng editor.', code: 'login_required' }, 401);
  }
  if (!isTurnstileConfigured(env)) {
    return json({ error: 'Máy chủ chưa cấu hình xác minh bảo mật.', code: 'verification_unavailable' }, 503);
  }
  if (!(await isVerificationGrantValid(request, env.TURNSTILE_SECRET_KEY))) {
    return json({ error: 'Bạn cần xác minh trước khi obfuscate.', code: 'verification_required' }, 403);
  }

  if ((request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'Content-Type phải là application/json.' }, 415);
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_REQUEST_BYTES) return json({ error: 'Request vượt quá giới hạn dung lượng.' }, 413);

  let body;
  try {
    const raw = await readBoundedText(request, MAX_REQUEST_BYTES);
    body = JSON.parse(raw);
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 400;
    return json({ error: status === 413 ? error.message : 'JSON gửi lên không hợp lệ.' }, status);
  }

  const source = body && body.source;
  if (typeof source !== 'string' || !source.trim()) return json({ error: 'Source đang trống hoặc không hợp lệ.' }, 400);

  const sourceBytes = encoder.encode(source);
  if (sourceBytes.byteLength > MAX_SOURCE_BYTES) {
    return json({ error: `Source vượt giới hạn ${MAX_SOURCE_BYTES.toLocaleString('en-US')} bytes.` }, 413);
  }

  const language = String(body.language || 'auto').trim().toLowerCase();
  const allowedLanguages = new Set(['auto', 'lua', 'lua51', 'lua5.1', 'lua5x', 'lua5.x', '5.x', 'lua5', 'luau', 'roblox']);
  if (!allowedLanguages.has(language)) return json({ error: 'Language chỉ nhận auto, Lua 5.x hoặc Luau.' }, 400);

  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (!consumeRateLimit(clientIp)) return json({ error: 'Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau một phút.' }, 429);
  if (activeJobs >= MAX_CONCURRENT_JOBS) return json({ error: 'Máy chủ đang xử lý một tác vụ khác. Vui lòng thử lại sau.' }, 429);

  activeJobs += 1;
  const startedAt = performance.now();
  let cancelled = false;
  let finished = false;
  const stream = new ReadableStream({
    start(controller) {
      const send = (event, data) => {
        if (cancelled || finished) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const run = async () => {
        try {
          if (!(acceleratorWasm instanceof WebAssembly.Module)) {
            throw new Error('Không thể nạp bộ tăng tốc WebAssembly của Thodev.');
          }

          send('queued', { position: 1, maximumQueue: 0 });
          const output = await obfuscateLua(source, {
            runtimeProtection: true,
            language,
            onProgress(progress) {
              if (cancelled) throw new Error('Client đã ngắt kết nối.');
              const value = Math.max(0, Math.min(100, Number(progress) || 0));
              send('progress', { progress: value, stage: progressStage(value) });
            }
          });

          if (cancelled) return;
          if (typeof output !== 'string' || output.length === 0) throw new Error('Không tạo được output.');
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
              error: error && error.message ? error.message : 'Không thể obfuscate source.',
              line: Number.isInteger(error && error.line) ? error.line : null,
              column: Number.isInteger(error && error.column) ? error.column : null,
              dialect: error && typeof error.dialect === 'string' ? error.dialect : language
            });
          }
        } finally {
          finished = true;
          activeJobs = Math.max(0, activeJobs - 1);
          try {
            controller.close();
          } catch {}
        }
      };

      void run();
    },
    cancel() {
      cancelled = true;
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
        const error = new Error('Request vượt quá giới hạn dung lượng.');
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

function consumeRateLimit(clientIp) {
  const now = Date.now();
  if (rateBuckets.size > 4000) {
    for (const [key, bucket] of rateBuckets) {
      if (now - bucket.startedAt >= RATE_WINDOW_MS) rateBuckets.delete(key);
    }
  }

  const current = rateBuckets.get(clientIp);
  if (!current || now - current.startedAt >= RATE_WINDOW_MS) {
    rateBuckets.set(clientIp, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= MAX_JOBS_PER_MINUTE) return false;
  current.count += 1;
  return true;
}

function progressStage(progress) {
  if (progress >= 90) return 'Đang hoàn thiện runtime';
  if (progress >= 80) return 'Đang xác thực payload';
  if (progress >= 70) return 'Đang mã hóa payload';
  if (progress >= 66) return 'Đang chuẩn bị khóa build';
  if (progress >= 58) return 'Đang tối ưu máy ảo';
  if (progress >= 38) return 'Đang biên dịch bytecode';
  if (progress >= 20) return 'Đang phân tích cú pháp';
  return 'Đang đọc mã nguồn';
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
