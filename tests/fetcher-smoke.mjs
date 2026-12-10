import assert from 'node:assert/strict';
import {
  fetchTextSource,
  isPublicIpv4,
  normalizeFetchUrl,
  MAX_FETCH_BYTES
} from '../web-fetcher.js';

for (const address of ['1.1.1.1', '8.8.8.8', '93.184.216.34']) {
  assert.equal(isPublicIpv4(address), true, address + ' should be accepted as public IPv4');
}
for (const address of [
  '0.0.0.0',
  '10.0.0.1',
  '100.64.0.1',
  '127.0.0.1',
  '169.254.169.254',
  '172.16.0.1',
  '192.0.0.1',
  '192.0.2.1',
  '192.168.1.1',
  '198.18.0.1',
  '198.51.100.1',
  '203.0.113.1',
  '224.0.0.1',
  '240.0.0.1',
  '255.255.255.255'
]) {
  assert.equal(isPublicIpv4(address), false, address + ' must be blocked');
}

assert.equal(normalizeFetchUrl('https://example.com/path?q=1').href, 'https://example.com/path?q=1');
for (const address of [
  'http://example.com',
  'file:///etc/passwd',
  'https://127.0.0.1/',
  'https://[::1]/',
  'https://localhost/',
  'https://router.local/',
  'https://metadata.google.internal/',
  'https://user:pass@example.com/',
  'https://example.com:8443/'
]) {
  assert.throws(() => normalizeFetchUrl(address), undefined, address + ' must be rejected');
}

const mockResponses = [
  {
    status: 302,
    headers: { location: '/source.lua' },
    body: Buffer.alloc(0)
  },
  {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'content-length': String(Buffer.byteLength('print("secure")\n', 'utf8')) },
    body: Buffer.from('print("secure")\n', 'utf8')
  }
];
let requestCount = 0;
const fetched = await fetchTextSource('https://example.com/start', {
  resolveHost: async hostname => {
    assert.equal(hostname, 'example.com');
    return { address: '93.184.216.34', family: 4 };
  },
  request: async (url, address) => {
    assert.equal(address.family, 4);
    requestCount++;
    return mockResponses.shift();
  }
});
assert.equal(requestCount, 2);
assert.equal(fetched.redirects, 1);
assert.equal(fetched.finalUrl, 'https://example.com/source.lua');
assert.equal(fetched.contentType, 'text/plain');
assert.equal(fetched.body.toString('utf8'), 'print("secure")\n');
assert.equal(fetched.bytes, Buffer.byteLength('print("secure")\n'));

await assert.rejects(
  fetchTextSource('https://example.com/', {
    resolveHost: async () => ({ address: '127.0.0.1', family: 4 }),
    request: async () => {
      throw new Error('The request must not run for a private address.');
    }
  }),
  /restricted network address/
);

await assert.rejects(
  fetchTextSource('https://example.com/', {
    resolveHost: async () => ({ address: '93.184.216.34', family: 4 }),
    request: async () => ({
      status: 200,
      headers: { 'content-type': 'text/plain', 'content-length': String(MAX_FETCH_BYTES + 1) },
      body: Buffer.alloc(0)
    })
  }),
  /1 MB fetch limit/
);

await assert.rejects(
  fetchTextSource('https://example.com/', {
    resolveHost: async () => ({ address: '93.184.216.34', family: 4 }),
    request: async () => ({
      status: 200,
      headers: { 'content-type': 'application/zip' },
      body: Buffer.from([0x50, 0x4b, 0x03, 0x04])
    })
  }),
  /supported text/
);


await assert.rejects(
  fetchTextSource('https://example.com/', {
    resolveHost: async () => ({ address: '93.184.216.34', family: 4 }),
    request: async () => ({
      status: 200,
      headers: { 'content-type': 'text/plain', 'content-encoding': 'gzip' },
      body: Buffer.from('compressed')
    })
  }),
  /Compressed responses/
);

await assert.rejects(
  fetchTextSource('https://example.com/', {
    resolveHost: async () => ({ address: '93.184.216.34', family: 4 }),
    request: async () => ({
      status: 200,
      headers: { 'content-type': 'text/plain' },
      body: Buffer.from([0xff, 0xfe, 0xfd])
    })
  }),
  /valid UTF-8/
);

await assert.rejects(
  fetchTextSource('https://example.com/', {
    timeoutMs: 15,
    resolveHost: async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
      return { address: '93.184.216.34', family: 4 };
    },
    request: async () => {
      throw new Error('The HTTP request must not start after the shared deadline expires.');
    }
  }),
  /timed out/
);

let redirectRequests = 0;
let redirectResolutions = 0;
await assert.rejects(
  fetchTextSource('https://example.com/start', {
    resolveHost: async hostname => {
      redirectResolutions++;
      return {
        address: hostname === 'example.com' ? '93.184.216.34' : '10.0.0.8',
        family: 4
      };
    },
    request: async () => {
      redirectRequests++;
      return {
        status: 302,
        headers: { location: 'https://private.example.com/source.lua' },
        body: Buffer.alloc(0)
      };
    }
  }),
  /restricted network address/
);
assert.equal(redirectRequests, 1, 'redirect destinations must be DNS-checked before a second request');
assert.equal(redirectResolutions, 2, 'each redirect host must be independently resolved and checked');

process.stdout.write('PASS fetcher | HTTPS-only | SSRF blocks | redirects | text MIME | UTF-8 | 1 MB cap\n');
