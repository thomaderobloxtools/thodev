import { grantPasteLinkBonusRefill, isDiscordUserId } from '../../_lib/paste-link-quota.js';

const encoder = new TextEncoder();

export async function onRequestPost({ request, env = {} }) {
  const expected = String(env.PASTE_QUOTA_GRANT_SECRET || '');
  const provided = String(request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!expected || expected.length < 32 || !constantTimeEqual(provided, expected)) {
    return json({ error: 'Unauthorized.' }, 401);
  }
  if ((request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'Content-Type must be application/json.' }, 415);
  }
  if (!env.PASTE_QUOTA_DB) return json({ error: 'Raw link quota storage is not configured.' }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const userId = String(body && body.userId || '');
  if (!isDiscordUserId(userId)) return json({ error: 'Invalid Discord user ID.' }, 400);

  try {
    const row = await grantPasteLinkBonusRefill(env.PASTE_QUOTA_DB, userId);
    return json({
      ok: true,
      granted: row && row.bonus_refill_used_at === null,
      bonusRefillAvailable: !!row && row.bonus_refill_granted_at !== null && row.bonus_refill_used_at === null
    }, 200);
  } catch {
    return json({ error: 'Could not register the account bonus.' }, 503);
  }
}

function constantTimeEqual(left, right) {
  const a = encoder.encode(String(left));
  const b = encoder.encode(String(right));
  let mismatch = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) mismatch |= (a[index] || 0) ^ (b[index] || 0);
  return mismatch === 0;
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
