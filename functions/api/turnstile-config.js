import { isTurnstileConfigured, isVerificationGrantValid } from '../_lib/turnstile.js';

export async function onRequestGet({ request, env = {} }) {
  if (!isTurnstileConfigured(env)) {
    return json({ enabled: false, verified: false, error: 'Máy chủ chưa cấu hình xác minh bảo mật.' }, 503);
  }
  const verified = await isVerificationGrantValid(request, env.TURNSTILE_SECRET_KEY);
  return json({ enabled: true, siteKey: String(env.TURNSTILE_SITE_KEY), verified }, 200);
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin'
    }
  });
}
