export async function onRequestGet({ env }) {
  const backend = String(env.OBFUSCATOR_BACKEND_URL || '').trim();
  const secret = String(env.OBFUSCATOR_API_SECRET || '').trim();
  if (!backend || secret.length < 32) return json({ ok: false, error: 'Backend chưa được cấu hình.' }, 503);
  try {
    const target = new URL('/health', backend);
    if (target.protocol !== 'https:') return json({ ok: false, error: 'Backend URL phải sử dụng HTTPS.' }, 503);
    const response = await fetch(target, { headers: { 'Authorization': `Bearer ${secret}` }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) return json({ ok: false, error: 'Backend không phản hồi bình thường.' }, 502);
    const status = await response.json();
    return json({ ok: true, service: 'thodev-obfuscator', maxSourceBytes: Number(status.maxSourceBytes) || 262144 }, 200);
  } catch {
    return json({ ok: false, error: 'Không thể kết nối backend.' }, 502);
  }
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin'
    }
  });
}
