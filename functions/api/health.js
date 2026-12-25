export function onRequestGet() {
  return new Response(JSON.stringify({
    ok: true,
    service: 'thodev-obfuscator',
    runtime: 'cloudflare-pages-functions',
    maxSourceBytes: 256 * 1024,
    maxConcurrentJobsPerIsolate: 1
  }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin'
    }
  });
}
