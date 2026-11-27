import { clearCaptchaSessionCookie, createCaptchaSessionCookie, hasValidCaptchaSession } from '../_lib/captcha.js';
export async function onRequestPost(context) {
  const { request, env } = context, url = new URL(request.url);
  const origin = request.headers.get('Origin'), fetchSite = request.headers.get('sec-fetch-site');
  if ((origin && origin !== url.origin) || fetchSite === 'cross-site') return json({ error: 'Request origin rejected.' }, 403);
  if (!(request.headers.get('content-type') || '').toLowerCase().includes('application/json')) return json({ error: 'Content-Type phải là application/json.' }, 415);
  let body; try { body = await request.json(); } catch { return json({ error: 'Dữ liệu xác minh không hợp lệ.' }, 400); }
  if (body && body.action === 'end') return json({ success: true }, 200, { 'Set-Cookie': clearCaptchaSessionCookie() });
  if (body && body.action === 'status') {
    const valid = await hasValidCaptchaSession(request, env);
    return json({ success: valid, expiresIn: valid ? 3600 : 0 }, valid ? 200 : 401);
  }
  const secret = env && env.TURNSTILE_SECRET_KEY, sessionSecret = env && env.TURNSTILE_SESSION_SECRET;
  if (typeof secret !== 'string' || !secret || typeof sessionSecret !== 'string' || sessionSecret.length < 32) return json({ error: 'CAPTCHA chưa được cấu hình đầy đủ trên máy chủ.' }, 503);
  const token = body && body.token;
  if (typeof token !== 'string' || token.length < 20 || token.length > 4096) return json({ error: 'Bạn chưa hoàn thành captcha, vui lòng xác minh lại.' }, 403);
  try {
    const verifyBody = new URLSearchParams({ secret, response: token }), remoteIp = request.headers.get('CF-Connecting-IP');
    if (remoteIp) verifyBody.set('remoteip', remoteIp);
    const verifyResponse = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: verifyBody });
    const result = await verifyResponse.json(), hostname = String(result && result.hostname || '').toLowerCase(), action = String(result && result.action || '');
    if (!verifyResponse.ok || result.success !== true || hostname !== url.hostname.toLowerCase() || action !== 'tdev_app') return json({ error: 'Bạn chưa hoàn thành captcha, vui lòng xác minh lại.' }, 403);
    const cookie = await createCaptchaSessionCookie(request, env);
    return json({ success: true, expiresIn: 3600 }, 200, { 'Set-Cookie': cookie });
  } catch (_) { return json({ error: 'Không thể xác minh CAPTCHA lúc này. Vui lòng thử lại.' }, 502); }
}
export async function onRequestGet() { return json({ error: 'Request method not available.' }, 405); }
function json(data, status = 200, extraHeaders = {}) { return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, max-age=0', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin', ...extraHeaders } }); }
