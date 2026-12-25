import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { TextDecoder } from 'node:util';
import { parseMemoryGuardMb, workerResourceLimitsFor } from './bot-runtime-policy.js';

const MAX_SOURCE_BYTES = readInteger(process.env.TDEV_WEB_MAX_SOURCE_BYTES, 256 * 1024, 32 * 1024, 10 * 1024 * 1024);
const MAX_REQUEST_BYTES = MAX_SOURCE_BYTES * 6 + 8192;
const MAX_QUEUE = readInteger(process.env.TDEV_WEB_MAX_QUEUED_JOBS, 5, 0, 30);
const MAX_CONCURRENT = readInteger(process.env.TDEV_WEB_MAX_CONCURRENT_JOBS, 1, 1, 2);
const MAX_PROCESSING_MS = readInteger(process.env.TDEV_WEB_MAX_PROCESSING_MS, 180000, 10000, 300000);
const RATE_LIMIT_COUNT = readInteger(process.env.TDEV_WEB_RATE_LIMIT, 8, 1, 60);
const MEMORY_GUARD_MB = parseMemoryGuardMb(process.env.TDEV_MEMORY_GUARD_MB, 440);
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const API_SECRET = String(process.env.OBFUSCATOR_API_SECRET || '');
const ALLOWED_ORIGINS = new Set(String(process.env.WEB_ORIGINS || 'https://thodev.site,https://www.thodev.site').split(',').map(value => value.trim()).filter(Boolean));
const queue = [];
const rateBuckets = new Map();
let activeJobs = 0;

function readInteger(value, fallback, min, max) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

function sendJson(response, status, data) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin'
  });
  response.end(JSON.stringify(data));
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function hasValidAuthorization(request) {
  if (API_SECRET.length < 32) return false;
  const header = String(request.headers.authorization || '');
  if (!header.startsWith('Bearer ')) return false;
  return safeEqual(header.slice(7), API_SECRET);
}

function allowRate(request) {
  if (rateBuckets.size > 5000) {
    const now = Date.now();
    for (const [key, value] of rateBuckets) {
      if (now - value.startedAt >= RATE_LIMIT_WINDOW_MS) rateBuckets.delete(key);
    }
  }
  const forwarded = String(request.headers['x-client-ip'] || request.headers['cf-connecting-ip'] || '').trim();
  const address = forwarded || request.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(address);
  if (!bucket || now - bucket.startedAt >= RATE_LIMIT_WINDOW_MS) {
    rateBuckets.set(address, { startedAt: now, count: 1 });
    return true;
  }
  if (bucket.count >= RATE_LIMIT_COUNT) return false;
  bucket.count += 1;
  return true;
}

async function readJsonBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_REQUEST_BYTES) {
      const error = new Error('Request vượt quá giới hạn dung lượng.');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('JSON gửi lên không hợp lệ.');
    error.status = 400;
    throw error;
  }
  return parsed;
}

function memoryAvailable() {
  return MEMORY_GUARD_MB === 0 || process.memoryUsage().rss < MEMORY_GUARD_MB * 1024 * 1024;
}

function sendEvent(response, event, data) {
  if (response.destroyed || response.writableEnded) return false;
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  return true;
}

function removeQueuedJob(job) {
  const index = queue.indexOf(job);
  if (index >= 0) queue.splice(index, 1);
}

function runJob(job) {
  return new Promise(resolve => {
    if (job.cancelled || job.response.destroyed) {
      resolve();
      return;
    }

    job.startedAt = Date.now();
    let settled = false;
    let worker;
    let timeout;

    const finish = async (event, data) => {
      if (settled) return;
      settled = true;
      job.finished = true;
      clearTimeout(timeout);
      if (worker) await worker.terminate().catch(() => {});
      if (!job.cancelled && !job.response.destroyed) {
        sendEvent(job.response, event, data);
        job.response.end();
      }
      resolve();
    };

    try {
      worker = new Worker(new URL('./obfuscate-worker.js', import.meta.url), {
        workerData: {
          sourceBytes: job.sourceBytes,
          language: job.language
        },
        resourceLimits: workerResourceLimitsFor(job.sourceBytes.byteLength)
      });
      job.worker = worker;
      timeout = setTimeout(() => {
        finish('error', { error: 'Tác vụ vượt quá thời gian xử lý cho phép.' });
      }, MAX_PROCESSING_MS);
      timeout.unref?.();

      worker.on('message', message => {
        if (settled || job.cancelled) return;
        if (message && message.type === 'progress') {
          sendEvent(job.response, 'progress', {
            progress: Number(message.progress) || 0,
            stage: progressStage(Number(message.progress) || 0)
          });
          return;
        }
        if (!message || message.type !== 'result') return;
        if (!message.ok) {
          finish('error', {
            error: message.message || 'Không thể obfuscate source.',
            line: message.line,
            column: message.column,
            dialect: message.dialect || job.language
          });
          return;
        }
        const outputBytes = message.outputBytes instanceof Uint8Array
          ? message.outputBytes
          : new Uint8Array(message.outputBytes || []);
        const output = new TextDecoder('utf-8', { fatal: true }).decode(outputBytes);
        finish('result', {
          output,
          sourceBytes: job.sourceBytes.byteLength,
          outputBytes: outputBytes.byteLength,
          sourceSha256: message.sourceSha256 || null,
          processingMs: Date.now() - job.startedAt
        });
      });

      worker.once('error', error => {
        finish('error', { error: error?.message || 'Worker gặp lỗi trong quá trình xử lý.' });
      });

      worker.once('exit', code => {
        if (!settled && !job.cancelled) {
          finish('error', { error: code === 0 ? 'Worker kết thúc mà không trả output.' : 'Worker dừng bất thường.' });
        }
      });
    } catch (error) {
      finish('error', { error: error?.message || 'Không thể khởi chạy worker.' });
    }
  });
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

function pumpQueue() {
  while (activeJobs < MAX_CONCURRENT && queue.length) {
    const job = queue.shift();
    if (job.cancelled || job.response.destroyed) continue;
    if (!memoryAvailable()) {
      job.finished = true;
      sendEvent(job.response, 'error', { error: 'Backend đang gần giới hạn RAM. Vui lòng thử lại sau.' });
      job.response.end();
      continue;
    }
    activeJobs += 1;
    runJob(job).finally(() => {
      activeJobs = Math.max(0, activeJobs - 1);
      pumpQueue();
    });
  }
}

async function handleObfuscate(request, response) {
  if (API_SECRET.length < 32) {
    sendJson(response, 503, { error: 'Backend chưa được cấu hình OBFUSCATOR_API_SECRET hợp lệ.' });
    return;
  }
  if (!hasValidAuthorization(request)) {
    sendJson(response, 401, { error: 'Unauthorized.' });
    return;
  }
  const origin = String(request.headers.origin || '');
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    sendJson(response, 403, { error: 'Origin không được phép.' });
    return;
  }
  if (String(request.headers['content-type'] || '').toLowerCase().split(';')[0] !== 'application/json') {
    sendJson(response, 415, { error: 'Content-Type phải là application/json.' });
    return;
  }
  if (!allowRate(request)) {
    sendJson(response, 429, { error: 'Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau một phút.' });
    return;
  }

  let body;
  try {
    const contentLength = Number(request.headers['content-length'] || 0);
    if (contentLength > MAX_REQUEST_BYTES) {
      sendJson(response, 413, { error: 'Request vượt quá giới hạn dung lượng.' });
      return;
    }
    body = await readJsonBody(request);
  } catch (error) {
    sendJson(response, error.status || 400, { error: error.message || 'Không thể đọc request.' });
    return;
  }

  const source = body && body.source;
  if (typeof source !== 'string' || !source.trim()) {
    sendJson(response, 400, { error: 'Source đang trống hoặc không hợp lệ.' });
    return;
  }
  const language = String(body.language || 'auto').trim().toLowerCase();
  if (!['auto', 'lua', 'lua51', 'lua5.1', 'lua5x', 'lua5.x', '5.x', 'lua5', 'luau', 'roblox'].includes(language)) {
    sendJson(response, 400, { error: 'Language chỉ nhận auto, Lua 5.x hoặc Luau.' });
    return;
  }
  const sourceBytes = new TextEncoder().encode(source);
  if (sourceBytes.byteLength > MAX_SOURCE_BYTES) {
    sendJson(response, 413, { error: `Source vượt giới hạn ${MAX_SOURCE_BYTES.toLocaleString('en-US')} bytes.` });
    return;
  }
  if (!memoryAvailable()) {
    sendJson(response, 503, { error: 'Backend đang gần giới hạn RAM. Vui lòng thử lại sau.' });
    return;
  }
  if (activeJobs >= MAX_CONCURRENT && queue.length >= MAX_QUEUE) {
    sendJson(response, 429, { error: 'Hàng đợi đang đầy. Vui lòng thử lại sau.' });
    return;
  }

  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin'
  });
  response.flushHeaders?.();

  const job = {
    sourceBytes,
    language,
    response,
    worker: null,
    cancelled: false,
    finished: false,
    startedAt: 0
  };
  response.on('close', () => {
    if (job.finished) return;
    job.cancelled = true;
    removeQueuedJob(job);
    if (job.worker) job.worker.terminate().catch(() => {});
  });

  queue.push(job);
  sendEvent(response, 'queued', { position: queue.length + activeJobs, maximumQueue: MAX_QUEUE });
  pumpQueue();
}

export function startWebApi() {
  const port = readInteger(process.env.PORT || process.env.SERVER_PORT || process.env.SERVER_PORT_1, 3000, 1, 65535);
  const server = createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/health') {
      if (API_SECRET.length < 32) {
        sendJson(response, 503, { ok: false, error: 'Backend secret chưa được cấu hình.' });
        return;
      }
      if (!hasValidAuthorization(request)) {
        sendJson(response, 401, { ok: false, error: 'Unauthorized.' });
        return;
      }
      sendJson(response, 200, { ok: true, service: 'thodev-obfuscator-api', maxSourceBytes: MAX_SOURCE_BYTES, maxQueue: MAX_QUEUE, maxConcurrent: MAX_CONCURRENT });
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/obfuscate') {
      handleObfuscate(request, response).catch(error => {
        if (!response.headersSent) sendJson(response, 500, { error: 'Lỗi backend.' });
        else if (!response.writableEnded) {
          sendEvent(response, 'error', { error: error?.message || 'Lỗi backend.' });
          response.end();
        }
      });
      return;
    }
    sendJson(response, 404, { error: 'Not found.' });
  });

  server.requestTimeout = 30000;
  server.headersTimeout = 35000;
  server.keepAliveTimeout = 65000;
  server.listen(port, '0.0.0.0', () => {
    process.stdout.write(`Thodev web API listening on 0.0.0.0:${port}\n`);
  });
  return server;
}
