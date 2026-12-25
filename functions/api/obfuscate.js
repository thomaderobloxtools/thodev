export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('origin');
  const requestOrigin = new URL(request.url).origin;
  if (origin && origin !== requestOrigin) return json({ error: 'Origin không hợp lệ.' }, 403);

  const backend = String(env.OBFUSCATOR_BACKEND_URL || '').trim();
  const secret = String(env.OBFUSCATOR_API_SECRET || '').trim();
  if (!backend || secret.length < 32) {
    return json({ error: 'Backend chưa được cấu hình. Vui lòng thử lại sau.' }, 503);
  }

  let target;
  try {
    target = new URL('/api/obfuscate', backend);
    if (target.protocol !== 'https:') return json({ error: 'Backend URL phải sử dụng HTTPS.' }, 503);
  } catch {
    return json({ error: 'Backend URL không hợp lệ.' }, 503);
  }

  try {
    const headers = new Headers({
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${secret}`
    });
    if (origin) headers.set('Origin', origin);
    const clientIp = request.headers.get('CF-Connecting-IP');
    if (clientIp) headers.set('X-Client-IP', clientIp);

    const upstream = await fetch(target, {
      method: 'POST',
      headers,
      body: request.body,
      signal: request.signal
    });
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    responseHeaders.set('X-Content-Type-Options', 'nosniff');
    responseHeaders.set('X-Frame-Options', 'DENY');
    responseHeaders.set('Referrer-Policy', 'same-origin');
    responseHeaders.delete('Access-Control-Allow-Origin');
    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders
    });
  } catch {
    return json({ error: 'Không thể kết nối backend. Vui lòng thử lại sau.' }, 502);
  }
}

export function onRequestGet() {
  return json({ error: 'Method not allowed.' }, 405);
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Allow': 'POST'
    }
  });
}
