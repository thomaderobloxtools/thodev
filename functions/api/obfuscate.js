// functions/api/obfuscate.js
import { obfuscateLua } from '../_lib/obfuscator.js';

const MAX_SOURCE_BYTES = 5 * 1024 * 1024;

export async function onRequestPost(context) {
  const { request } = context;
  try {
    const contentType = request.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return jsonResponse({ error: 'Content-Type phải là application/json.' }, 415);
    }

    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_SOURCE_BYTES + 8192) {
      return jsonResponse({ error: 'Source quá lớn (tối đa 5 MB).' }, 413);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'JSON gửi lên không hợp lệ.' }, 400);
    }
    const source = body && body.source;
    if (typeof source !== 'string' || !source.trim()) {
      return jsonResponse({ error: 'Source không hợp lệ hoặc đang trống.' }, 400);
    }

    const sourceBytes = new TextEncoder().encode(source).byteLength;
    if (sourceBytes > MAX_SOURCE_BYTES) {
      return jsonResponse({ error: 'Source quá lớn (tối đa 5 MB).' }, 413);
    }

    const obfuscated = obfuscateLua(source);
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
  return jsonResponse({ error: 'Chỉ hỗ trợ POST.' }, 405);
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
