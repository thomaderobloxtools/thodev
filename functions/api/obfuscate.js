// functions/api/obfuscate.js
import { obfuscateLua } from '../_lib/obfuscator.js';
import { hasValidCaptchaSession } from '../_lib/captcha.js';

const MAX_SOURCE_BYTES = 6 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_SOURCE_BYTES * 7 + 8192;

export async function onRequestPost(context) {
  const { request, env } = context;
  try {
    const requestUrl = new URL(request.url);
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    if ((origin && origin !== requestUrl.origin) || fetchSite === 'cross-site') {
      return jsonResponse({ error: 'Request origin rejected.' }, 403);
    }
    if (!(await hasValidCaptchaSession(request, env))) {
      return jsonResponse({ error: 'Bạn chưa hoàn thành captcha, vui lòng xác minh lại.' }, 403);
    }
    const contentType = request.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return jsonResponse({ error: 'Content-Type phải là application/json.' }, 415);
    }

    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_REQUEST_BYTES) {
      return jsonResponse({ error: 'Compiler Tdev VM v2.0.0 xử lý tối đa 6 MiB source mỗi lần. Bạn vẫn có thể nạp file lớn hơn vào editor, nhưng chưa thể obfuscate file lớn hơn giới hạn này.' }, 413);
    }

    let bodyText;
    try {
      bodyText = await readRequestTextLimited(request, MAX_REQUEST_BYTES);
    } catch (error) {
      if (error && error.name === 'PayloadTooLargeError') {
        return jsonResponse({ error: 'Compiler Tdev VM v2.0.0 xử lý tối đa 6 MiB source mỗi lần. Bạn vẫn có thể nạp file lớn hơn vào editor, nhưng chưa thể obfuscate file lớn hơn giới hạn này.' }, 413);
      }
      return jsonResponse({ error: 'Không thể đọc nội dung request.' }, 400);
    }

    let body;
    try {
      body = JSON.parse(bodyText);
    } catch {
      return jsonResponse({ error: 'JSON gửi lên không hợp lệ.' }, 400);
    }
    const source = body && body.source;
    if (typeof source !== 'string' || !source.trim()) {
      return jsonResponse({ error: 'Source không hợp lệ hoặc đang trống.' }, 400);
    }
    const requestedLanguage = body && body.language !== undefined ? String(body.language).trim().toLowerCase() : 'auto';
    if (!['auto','lua','lua51','lua5.1','5.1','lua52','lua5.2','5.2','lua53','lua5.3','5.3','lua54','lua5.4','5.4','lua55','lua5.5','5.5','luajit','luajit21','luau','roblox'].includes(requestedLanguage)) {
      return jsonResponse({ error: 'language chỉ nhận auto, lua5.1–lua5.5, luajit, luau hoặc roblox.' }, 400);
    }

    const sourceBytes = new TextEncoder().encode(source).byteLength;
    if (sourceBytes > MAX_SOURCE_BYTES) {
      return jsonResponse({ error: 'Compiler Tdev VM v2.0.0 hiện xử lý tối đa 6 MiB source mỗi lần.' }, 413);
    }

    const obfuscated = await obfuscateLua(source, { runtimeProtection: true, language: requestedLanguage });
    if (typeof obfuscated !== 'string' || !obfuscated.length) {
      return jsonResponse({ error: 'Không tạo được output.' }, 500);
    }
    return jsonResponse({ obfuscated });
  } catch (err) {
    const isLuaError = err && err.name === 'LuaToolError';
    const message = isLuaError
      ? `${err.message} (line ${err.line}, col ${err.column})`
      : (err && err.message ? err.message : 'Lỗi obfuscate.');
    return jsonResponse({ error: message }, isLuaError ? 400 : 500);
  }
}

export async function onRequestGet() {
  return jsonResponse({ error: 'Request method not available.' }, 405);
}

async function readRequestTextLimited(request, limit) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > limit) {
        await reader.cancel();
        const error = new Error('Payload too large');
        error.name = 'PayloadTooLargeError';
        throw error;
      }
      chunks.push(result.value);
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

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Allow': 'POST'
    }
  });
}
