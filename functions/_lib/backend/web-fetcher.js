import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { TextDecoder } from 'node:util';

export const MAX_FETCH_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 12000;
const MAX_REDIRECTS = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TEXT_CONTENT_TYPES = new Set([
  'text/html',
  'text/plain',
  'text/css',
  'text/xml',
  'application/xml',
  'application/xhtml+xml',
  'application/json',
  'application/javascript',
  'text/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'application/octet-stream'
]);
const BLOCKED_IPV4_CIDRS = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
];

function ipv4ToNumber(address) {
  if (net.isIP(address) !== 4) return null;
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return (((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3]) >>> 0;
}

function inCidr(address, network, prefix) {
  const value = ipv4ToNumber(address);
  const base = ipv4ToNumber(network);
  if (value === null || base === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((value & mask) >>> 0) === ((base & mask) >>> 0);
}

export function isPublicIpv4(address) {
  if (ipv4ToNumber(address) === null) return false;
  if (address === '255.255.255.255') return false;
  return !BLOCKED_IPV4_CIDRS.some(([network, prefix]) => inCidr(address, network, prefix));
}

export function normalizeFetchUrl(input) {
  const value = String(input ?? '').trim();
  if (!value || value.length > 2048) {
    throw new TypeError('Enter a valid HTTPS URL (maximum 2,048 characters).');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError('The URL is invalid. Include the complete HTTPS address.');
  }

  if (url.protocol !== 'https:') {
    throw new TypeError('Only HTTPS links are accepted.');
  }
  if (url.username || url.password) {
    throw new TypeError('URLs containing embedded credentials are not accepted.');
  }
  if (url.port && url.port !== '443') {
    throw new TypeError('Only the standard HTTPS port is accepted.');
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || net.isIP(hostname) !== 0 || hostname.includes('%')) {
    throw new TypeError('IP-address URLs are not accepted. Use a public hostname.');
  }
  if (!hostname.includes('.') || /\.(?:localhost|local|internal|test|example|invalid|onion)$/.test(hostname)) {
    throw new TypeError('Local and reserved hostnames are not accepted.');
  }

  url.hash = '';
  return url;
}

function awaitWithinDeadline(promise, deadlineAt) {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return Promise.reject(new Error('The source request timed out.'));

  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('The source request timed out.')), remaining);
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function resolvePublicIpv4(hostname) {
  let records;
  try {
    records = await dnsLookup(hostname, { all: true, family: 4, verbatim: true });
  } catch {
    throw new Error('The public hostname could not be resolved.');
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('The public hostname has no usable IPv4 address.');
  }

  for (const record of records) {
    if (record.family !== 4 || !isPublicIpv4(record.address)) {
      throw new Error('The URL resolves to a restricted network address and was blocked.');
    }
  }
  return records[0];
}

function requestOnce(url, addressRecord, timeoutMs = REQUEST_TIMEOUT_MS) {
  const boundedTimeout = Math.max(1, Math.min(REQUEST_TIMEOUT_MS, timeoutMs));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (error) reject(error);
      else resolve(value);
    };

    let deadlineTimer = null;
    const request = https.request({
      protocol: 'https:',
      hostname: url.hostname,
      port: 443,
      method: 'GET',
      path: url.pathname + url.search,
      servername: url.hostname,
      headers: {
        'User-Agent': 'ThodevFetcher/1.1.2',
        'Accept': 'text/html,text/plain,application/json,application/xml,application/javascript,text/css,*/*;q=0.1',
        'Accept-Encoding': 'identity',
        'Connection': 'close'
      },
      lookup(_hostname, options, callback) {
        if (options && options.all) {
          callback(null, [addressRecord]);
        } else {
          callback(null, addressRecord.address, 4);
        }
      }
    }, response => {
      const headers = response.headers || {};
      const status = Number(response.statusCode) || 0;

      if (REDIRECT_STATUSES.has(status)) {
        const location = headers.location;
        finish(null, { status, headers, body: Buffer.alloc(0), location });
        response.destroy();
        return;
      }

      const declaredLength = Number(headers['content-length'] || 0);
      if (Number.isFinite(declaredLength) && declaredLength > MAX_FETCH_BYTES) {
        response.destroy();
        finish(new Error('The source exceeds the 1 MB fetch limit.'));
        return;
      }

      const encoding = String(headers['content-encoding'] || 'identity').toLowerCase();
      if (encoding !== 'identity') {
        response.destroy();
        finish(new Error('Compressed responses are not accepted.'));
        return;
      }

      const chunks = [];
      let total = 0;
      response.on('data', chunk => {
        if (settled) return;
        total += chunk.length;
        if (total > MAX_FETCH_BYTES) {
          request.destroy(new Error('The source exceeds the 1 MB fetch limit.'));
          finish(new Error('The source exceeds the 1 MB fetch limit.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        finish(null, { status, headers, body: Buffer.concat(chunks, total), location: null });
      });
      response.on('error', error => finish(error));
    });

    deadlineTimer = setTimeout(() => {
      request.destroy(new Error('The source request timed out.'));
    }, boundedTimeout);
    request.setTimeout(boundedTimeout, () => {
      request.destroy(new Error('The source request timed out.'));
    });
    request.on('error', error => finish(error));
    request.end();
  });
}

export async function fetchTextSource(input, dependencies = {}) {
  const resolveHost = dependencies.resolveHost || resolvePublicIpv4;
  const sendRequest = dependencies.request || requestOnce;
  const timeoutMs = Math.max(1, Math.min(REQUEST_TIMEOUT_MS,
    Number.isFinite(dependencies.timeoutMs) ? Math.trunc(dependencies.timeoutMs) : REQUEST_TIMEOUT_MS));
  const deadlineAt = Date.now() + timeoutMs;
  let url = normalizeFetchUrl(input);
  const visited = new Set();
  let redirects = 0;

  while (true) {
    if (visited.has(url.href)) {
      throw new Error('The website returned a redirect loop.');
    }
    visited.add(url.href);

    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) throw new Error('The source request timed out.');

    const addressRecord = await awaitWithinDeadline(
      resolveHost(url.hostname, remainingMs),
      deadlineAt
    );
    if (!addressRecord || addressRecord.family !== 4 || !isPublicIpv4(addressRecord.address)) {
      throw new Error('The URL resolves to a restricted network address and was blocked.');
    }

    const requestRemainingMs = deadlineAt - Date.now();
    if (requestRemainingMs <= 0) throw new Error('The source request timed out.');
    const response = await awaitWithinDeadline(
      sendRequest(url, addressRecord, requestRemainingMs),
      deadlineAt
    );
    if (REDIRECT_STATUSES.has(response.status)) {
      const redirectLocation = response.location || response.headers?.location;
      if (!redirectLocation || redirects >= MAX_REDIRECTS) {
        throw new Error('The website redirected too many times or returned an invalid redirect.');
      }
      let nextUrl;
      try {
        nextUrl = new URL(redirectLocation, url);
      } catch {
        throw new Error('The website returned an invalid redirect URL.');
      }
      url = normalizeFetchUrl(nextUrl.href);
      redirects++;
      continue;
    }

    if (response.status !== 200) {
      throw new Error('The website returned HTTP ' + response.status + '.');
    }

    const encoding = String(response.headers?.['content-encoding'] || 'identity').toLowerCase();
    if (encoding !== 'identity') {
      throw new Error('Compressed responses are not accepted.');
    }

    const contentType = String(response.headers?.['content-type'] || '')
      .split(';', 1)[0]
      .trim()
      .toLowerCase();
    if (!TEXT_CONTENT_TYPES.has(contentType)) {
      throw new Error('The link did not return a supported text or source-code content type.');
    }

    const declaredLength = Number(response.headers?.['content-length'] || 0);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_FETCH_BYTES) {
      throw new Error('The source exceeds the 1 MB fetch limit.');
    }

    const body = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || '');
    if (body.length === 0) throw new Error('The website returned an empty response.');
    if (body.length > MAX_FETCH_BYTES) throw new Error('The source exceeds the 1 MB fetch limit.');

    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(body);
    } catch {
      throw new Error('The response is not valid UTF-8 text.');
    }
    if (text.includes('\u0000')) {
      throw new Error('The response appears to be binary data, not source text.');
    }

    return {
      finalUrl: url.href,
      body,
      bytes: body.length,
      contentType,
      redirects
    };
  }
}
