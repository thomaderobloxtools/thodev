import assert from 'node:assert/strict';
import {
  createVerificationCookie,
  createVerificationGrant,
  isTurnstileConfigured,
  isVerificationGrantValid,
  TURNSTILE_ACTION,
  VERIFICATION_TTL_SECONDS,
  verifyTurnstileToken
} from '../../turnstile.js';

const secret = 'test-turnstile-secret-that-is-long-enough';
const now = 1_800_000_000_000;
assert.equal(isTurnstileConfigured({ TURNSTILE_SECRET_KEY: secret, TURNSTILE_SITE_KEY: 'site-key' }), true);
assert.equal(isTurnstileConfigured({ TURNSTILE_SECRET_KEY: secret }), false);

let siteverifyCalled = false;
const accepted = await verifyTurnstileToken({
  token: 'valid-cloudflare-token',
  secret,
  hostname: 'thodev.site',
  remoteIp: '192.0.2.1',
  fetchImpl: async (url, options) => {
    siteverifyCalled = true;
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const form = new URLSearchParams(options.body);
    assert.equal(form.get('secret'), secret);
    assert.equal(form.get('response'), 'valid-cloudflare-token');
    assert.equal(form.get('remoteip'), '192.0.2.1');
    return new Response(JSON.stringify({ success: true, hostname: 'thodev.site', action: TURNSTILE_ACTION }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }
});
assert.equal(siteverifyCalled, true);
assert.equal(accepted.ok, true);

const wrongHost = await verifyTurnstileToken({
  token: 'token', secret, hostname: 'thodev.site',
  fetchImpl: async () => new Response(JSON.stringify({
    success: true, hostname: 'other.example', action: TURNSTILE_ACTION
  }), { status: 200 })
});
assert.equal(wrongHost.ok, false);

const wrongAction = await verifyTurnstileToken({
  token: 'token', secret, hostname: 'thodev.site',
  fetchImpl: async () => new Response(JSON.stringify({
    success: true, hostname: 'thodev.site', action: 'other_action'
  }), { status: 200 })
});
assert.equal(wrongAction.ok, false);

const grant = await createVerificationGrant('thodev.site', secret, now);
const cookie = createVerificationCookie(grant).split(';')[0];
const request = new Request('https://thodev.site/api/obfuscate', { headers: { Cookie: cookie } });
assert.equal(await isVerificationGrantValid(request, secret, now + 1000), true);
assert.equal(await isVerificationGrantValid(request, secret, now + (VERIFICATION_TTL_SECONDS + 1) * 1000), false);

const otherHost = new Request('https://other.example/api/obfuscate', { headers: { Cookie: cookie } });
assert.equal(await isVerificationGrantValid(otherHost, secret, now + 1000), false);

const [payloadPart, signaturePart] = grant.split('.');
const changedSignature = signaturePart[0] === 'A' ? 'B' : 'A';
const tamperedCookie = 'tdev_obf_verified=' + payloadPart + '.' + changedSignature + signaturePart.slice(1);
const tampered = new Request('https://thodev.site/api/obfuscate', { headers: { Cookie: tamperedCookie } });
assert.equal(await isVerificationGrantValid(tampered, secret, now + 1000), false);

process.stdout.write('PASS Turnstile token validation, hostname/action binding and two-hour signed session\n');
