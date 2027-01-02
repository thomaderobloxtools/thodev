import assert from 'node:assert/strict';
import { createServer as createProbeServer } from 'node:net';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';

async function reservePort() {
  const probe = createProbeServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

const port = await reservePort();
process.env.PORT = String(port);
process.env.OBFUSCATOR_API_SECRET = 'tdev-web-api-smoke-secret-'.padEnd(48, 'x');
process.env.WEB_ORIGINS = 'http://127.0.0.1';
process.env.TDEV_WEB_MAX_SOURCE_BYTES = '262144';
process.env.TDEV_WEB_RATE_LIMIT = '8';

const source = await readFile(new URL('./fixtures/web-sample.lua', import.meta.url), 'utf8');
const { startWebApi } = await import('../web-api.js');
const server = startWebApi();
await once(server, 'listening');
const base = `http://127.0.0.1:${port}`;
const headers = {
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${process.env.OBFUSCATOR_API_SECRET}`,
  'Origin': 'http://127.0.0.1'
};

try {
  const health = await fetch(`${base}/health`, { headers: { Authorization: `Bearer ${process.env.OBFUSCATOR_API_SECRET}` } });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const unauthorized = await fetch(`${base}/api/obfuscate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1' },
    body: JSON.stringify({ source: 'print("x")' })
  });
  assert.equal(unauthorized.status, 401);

  const badOrigin = await fetch(`${base}/api/obfuscate`, {
    method: 'POST',
    headers: { ...headers, Origin: 'https://invalid.example' },
    body: JSON.stringify({ source: 'print("x")' })
  });
  assert.equal(badOrigin.status, 403);

  const empty = await fetch(`${base}/api/obfuscate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ source: '   ' })
  });
  assert.equal(empty.status, 400);

  const response = await fetch(`${base}/api/obfuscate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ source, language: 'auto' })
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/event-stream/);
  const stream = await response.text();
  assert.match(stream, /event: queued/);
  assert.match(stream, /event: progress/);
  assert.match(stream, /event: result/);
  const resultBlock = stream.split('\n\n').find(block => block.startsWith('event: result'));
  assert.ok(resultBlock, 'result event must be present');
  const resultData = JSON.parse(resultBlock.split('\n').find(line => line.startsWith('data:')).slice(5));
  assert.match(resultData.output, /return\(function/);
  assert.ok(resultData.output.startsWith('-- Protected by Toobf Obfuscator'), 'API output must use the Toobf protection header.');
  assert.ok(resultData.outputBytes > 0);
  assert.ok(resultData.processingMs >= 0);

  process.stdout.write('PASS web API authentication, origin validation, SSE progress and default editor sample\n');
} finally {
  await new Promise(resolve => server.close(resolve));
}
