// functions/api/obfuscate.js
import { obfuscateLua } from '../_lib/obfuscator.js';

export async function onRequestPost(context) {
  const { request } = context;
  try {
    const body = await request.json();
    const source = body && body.source;
    if (!source || typeof source !== 'string') {
      return jsonResponse({ error: 'Source không hợp lệ.' }, 400);
    }
    if (source.length > 5 * 1024 * 1024) {
      return jsonResponse({ error: 'Source quá lớn (max 5MB).' }, 400);
    }
    const obfuscated = obfuscateLua(source);
    return jsonResponse({ obfuscated });
  } catch (err) {
    const message = err && err.name === 'LuaToolError'
      ? `${err.message} (line ${err.line}, col ${err.column})`
      : (err && err.message ? err.message : 'Lỗi obfuscate.');
    return jsonResponse({ error: message }, 500);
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
      'Cache-Control': 'no-store'
    }
  });
}
