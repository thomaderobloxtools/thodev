import { randomInteger } from './02-syntax-vm.js';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
export * from './02-syntax-vm.js';
const DEFAULT_ARX_CONSTANTS = Object.freeze({
  A1: 2654435769,
  A2: 2246822519,
  B1: 3040145981,
  B2: 2722418392
});
const BUILD_CONTEXT = new AsyncLocalStorage();

function createBuildBootstrapErrorCodes() {
  const alphabet = 'ABCDFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz2356789';
  const makeCode = () => {
    let value = 'r';
    for (let i = 0; i < 9; i++) value += alphabet[randomInteger(0, alphabet.length - 1)];
    return value;
  };
  return { E1: makeCode(), E2: makeCode(), E3: makeCode() };
}

function getBootstrapErrorCodes() {
  return BUILD_CONTEXT.getStore()?.bootstrapErrorCodes || { E1: 'E41', E2: 'E42', E3: 'E43' };
}

function createBuildArxConstants() {
  const values = new Set();
  while (values.size < 4) values.add(randomInteger(1, 0xffffffff));
  const [A1, A2, B1, B2] = values;
  return { A1, A2, B1, B2 };
}

function getArxConstants() {
  return BUILD_CONTEXT.getStore()?.arxConstants || DEFAULT_ARX_CONSTANTS;
}

function u32(x) { return x >>> 0; }
function bx32(a, b) { return (u32(a) ^ u32(b)) >>> 0; }
function add32(a, b) { return (a + b) >>> 0; }
function rotl32(x, n) {
  x = u32(x); n = ((n % 32) + 32) % 32;
  if (n === 0) return x;
  return u32((x << n) | (x >>> (32 - n)));
}

// Nửa vòng ARX (JS) — bản Lua tương ứng nằm trong runtime
function arxHalf(w0, w1, w2, w3, rc1, rc2) {
  w0 = (w0 + w1 + rc1) >>> 0;
  w3 = rotl32(bx32(w3, w0), 16);
  w2 = (w2 + w3 + rc2) >>> 0;
  w1 = rotl32(bx32(w1, w2), 12);
  return [w0, w1, w2, w3];
}

function arxBytesLE(words) {
  const out = [];
  for (const w of words) {
    out.push(w % 256, Math.floor(w / 256) % 256, Math.floor(w / 65536) % 256, Math.floor(w / 16777216) % 256);
  }
  return out;
}

// Keystream 16 byte cho block thứ b
function streamBlock(W0, W1, W2, W3, b) {
  let w0 = W0, w1 = W1, w2 = add32(W2, (b * 65579) % 4294967296), w3 = W3;
  const rc = getArxConstants();
  [w0, w1, w2, w3] = arxHalf(w0, w1, w2, w3, rc.A1, rc.A2);
  [w0, w1, w2, w3] = arxHalf(w0, w1, w2, w3, rc.B1, rc.B2);
  return arxBytesLE([w0, w1, w2, w3]);
}

// Mask diffusion theo vị trí (p1 = vị trí 1-based)
function diffusionMask(keyA, keyB, p1) {
  return (keyA + ((p1 % 65536) * 31) % 256 + (((p1 % 251) * (p1 % 251)) % 251 * keyB) % 251) % 256;
}

// ============================================================
// PAYLOAD ALPHABET / SBOX / LITERALS
// ============================================================
function createPayloadAlphabet() {
  const src = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}\\|;:'\",.<>/?~`";
  const chars = Array.from(src);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function createPayloadSBox() {
  const box = Array.from({ length: 256 }, (_, i) => i);
  for (let i = box.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [box[i], box[j]] = [box[j], box[i]];
  }
  return box;
}

function luaQuotedStringLiteral(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function luaFragmentedKey(value) {
  const text = String(value);
  const parts = [];
  let offset = 0;
  while (offset < text.length) {
    const remaining = text.length - offset;
    const size = remaining <= 3 ? remaining : Math.min(randomInteger(2, 3), remaining - 2);
    parts.push(text.slice(offset, offset + size));
    offset += size;
  }
  return '[' + parts.map(luaQuotedStringLiteral).join('..') + ']';
}

function luaEncodedBootstrapKey(value) {
  const encoded = encodeRuntimeByteStream(new TextEncoder().encode(String(value)));
  const rc = getArxConstants();
  return `__D(${luaQuotedStringLiteral(encoded.encoded)},${encoded.seeds.join(',')},${encoded.length},${luaQuotedStringLiteral(encoded.alphabet)},${rc.A1},${rc.A2},${rc.B1},${rc.B2})`;
}

function createBootstrapAlphabet() {
  const alphabet = Array.from({ length: 94 }, (_, index) => String.fromCharCode(index + 33));
  for (let i = alphabet.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [alphabet[i], alphabet[j]] = [alphabet[j], alphabet[i]];
  }
  return alphabet.join('');
}

function encodeRuntimeByteStream(bytes) {
  const input = Array.from(bytes || [], byte => Number(byte) & 255);
  const seeds = [
    randomInteger(0, 4294967295),
    randomInteger(0, 4294967295),
    randomInteger(0, 4294967295),
    randomInteger(0, 4294967295)
  ];
  let blockIndex = -1;
  let keystream = null;
  const cipher = input.map((byte, index) => {
    const block = Math.floor(index / 16);
    if (block !== blockIndex) {
      keystream = streamBlock(seeds[0], seeds[1], seeds[2], seeds[3], block);
      blockIndex = block;
    }
    return (byte + keystream[index % 16]) % 256;
  });

  const alphabet = createBootstrapAlphabet();
  let encoded = '';

  for (let offset = 0; offset < cipher.length; offset += 4) {
    const value =
      cipher[offset] * 16777216 +
      (cipher[offset + 1] || 0) * 65536 +
      (cipher[offset + 2] || 0) * 256 +
      (cipher[offset + 3] || 0);
    const digits = new Array(5);
    let remaining = value;

    for (let i = 4; i >= 0; i--) {
      digits[i] = remaining % 94;
      remaining = Math.floor(remaining / 94);
    }

    if (remaining !== 0) throw new Error('Bootstrap encoding failed.');
    for (const digit of digits) encoded += alphabet[digit];
  }

  return { seeds, encoded, length: input.length, alphabet };
}

function encodeBootstrapLiteral(value) {
  const activeBootstrapLiteralPool = BUILD_CONTEXT.getStore()?.bootstrapLiteralPool;
  if (activeBootstrapLiteralPool) {
    const isText = typeof value === 'string';
    const bytes = isText
      ? Array.from(new TextEncoder().encode(value))
      : Array.from(value || [], byte => Number(byte) & 255);
    const key = isText ? 's:' + value : 'b:' + bytes.join(',');
    let id = activeBootstrapLiteralPool.ids.get(key);
    if (!id) {
      id = activeBootstrapLiteralPool.values.length + 1;
      activeBootstrapLiteralPool.ids.set(key, id);
      activeBootstrapLiteralPool.values.push({ bytes });
    }
    return `__SREF(${id})`;
  }

  const bytes = typeof value === 'string'
    ? Array.from(new TextEncoder().encode(value))
    : Array.from(value || [], byte => Number(byte) & 255);
  const encoded = encodeRuntimeByteStream(bytes);
  const fragments = [];

  for (let offset = 0; offset < encoded.encoded.length;) {
    const remaining = encoded.encoded.length - offset;
    const size = remaining <= 56 ? remaining : randomInteger(24, 40);
    fragments.push(luaQuotedStringLiteral(encoded.encoded.slice(offset, offset + size)));
    offset += size;
  }

  const expression = fragments.length > 1
    ? `(${fragments.join('..')})`
    : (fragments[0] || "''");

  const rc = getArxConstants();
  return `__BDEC(${expression},${encoded.seeds.join(',')},${encoded.length},${luaQuotedStringLiteral(encoded.alphabet)},${rc.A1},${rc.A2},${rc.B1},${rc.B2})`;
}

function encodeBootstrapLiteralPool(pool) {
  const bytes = [];

  for (const entry of pool.values) {
    const data = entry.bytes;
    const length = data.length;
    bytes.push(
      length % 256,
      Math.floor(length / 256) % 256,
      Math.floor(length / 65536) % 256,
      Math.floor(length / 16777216) % 256
    );
    for (const byte of data) bytes.push(byte);
  }

  const encoded = encodeRuntimeByteStream(bytes);
  const fragments = [];

  for (let offset = 0; offset < encoded.encoded.length;) {
    const remaining = encoded.encoded.length - offset;
    const size = remaining <= 72 ? remaining : randomInteger(32, 48);
    fragments.push(luaQuotedStringLiteral(encoded.encoded.slice(offset, offset + size)));
    offset += size;
  }

  const expression = fragments.length > 1
    ? `(${fragments.join('..')})`
    : (fragments[0] || "''");

  const rc = getArxConstants();
  return `local __PL=__BDEC(${expression},${encoded.seeds.join(',')},${encoded.length},${luaQuotedStringLiteral(encoded.alphabet)},${rc.A1},${rc.A2},${rc.B1},${rc.B2});local __SL={};local __PP=1;for __PI=1,${pool.values.length} do local __PN=__byte(__PL,__PP)+__byte(__PL,__PP+1)*256+__byte(__PL,__PP+2)*65536+__byte(__PL,__PP+3)*16777216;__PP=__PP+4;__SL[__PI]=__sub(__PL,__PP,__PP+__PN-1);__PP=__PP+__PN end;local __SREF=function(i)return __SL[i] end;__PL=nil;__PP=nil`;
}

function luaByteStringLiteral(value) {
  return encodeBootstrapLiteral(value);
}

function luaEncodedIdentifierLiteral(value) {
  return encodeBootstrapLiteral(String(value));
}

// Mã hoá payload: raw -> diffusion -> ARX stream -> sbox -> base94 packing

function fillRandomWords(words) {
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    for (let offset = 0; offset < words.length; offset += 16384) {
      globalThis.crypto.getRandomValues(words.subarray(offset, Math.min(words.length, offset + 16384)));
    }
  } else {
    for (let offset = 0; offset < words.length; offset += 16384) {
      randomFillSync(words.subarray(offset, Math.min(words.length, offset + 16384)));
    }
  }
}
function getNativeEncoderPath() {
  const configuredPath = process.env.TDEV_VM_NATIVE_PATH?.trim();
  if (configuredPath) return configuredPath;
  const binaryName = process.platform === 'win32' ? 'tdev-payload-encoder.exe' : 'tdev-payload-encoder';
  return fileURLToPath(new URL('../build/' + binaryName, import.meta.url));
}

function nativeRuntimeAvailable() {
  if (typeof process === 'undefined' || process.release?.name !== 'node' || typeof nodeSpawn !== 'function') return false;
  try {
    return existsSync(getNativeEncoderPath());
  } catch {
    return false;
  }
}
function makeNativePayloadPacket(bytes, pads, keys) {
  const alphabet = new TextEncoder().encode(keys.alphabet);
  const sbox = Uint8Array.from(keys.payloadSBox);
  const stream = keys.stream;
  const rc = getArxConstants();
  const config = [stream.W0, stream.W1, stream.W2, stream.W3, stream.dseed, stream.keyA, stream.keyB, rc.A1, rc.A2, rc.B1, rc.B2];
  const packet = new Uint8Array(12 + bytes.length + pads.length * 4 + alphabet.length + sbox.length + config.length * 4);
  packet.set([84, 68, 86, 50], 0);
  const view = new DataView(packet.buffer);
  view.setUint32(4, bytes.length, true);
  view.setUint32(8, alphabet.length, true);
  let offset = 12;
  packet.set(bytes, offset);
  offset += bytes.length;
  packet.set(new Uint8Array(pads.buffer, pads.byteOffset, pads.byteLength), offset);
  offset += pads.byteLength;
  packet.set(alphabet, offset);
  offset += alphabet.length;
  packet.set(sbox, offset);
  offset += sbox.length;
  for (let i = 0; i < config.length; i++) view.setUint32(offset + i * 4, config[i], true);
  return packet;
}
const NATIVE_ENCODER_TIMEOUT_MS = 45000;
async function encodePayloadAlphabetNative(bytes, keys) {
  if (!nativeRuntimeAvailable()) return null;
  const pads = new Uint32Array(bytes.length);
  fillRandomWords(pads);
  const packet = makeNativePayloadPacket(bytes, pads, keys);
  const expectedLength = bytes.length * 2;
  return await new Promise(resolve => {
    let child, settled = false, total = 0, timeout = null;
    const chunks = [];
    const finish = value => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      resolve(value);
    };
    const stopChild = () => {
      try {
        if (child && !child.killed) child.kill();
      } catch {}
    };
    try {
      child = nodeSpawn(getNativeEncoderPath(), [], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
        env: {
          PATH: process.env.PATH || '',
          LANG: 'C',
          LC_ALL: 'C'
        }
      });
    } catch {
      finish(null);
      return;
    }
    timeout = setTimeout(() => {
      stopChild();
      finish(null);
    }, NATIVE_ENCODER_TIMEOUT_MS);
    timeout.unref?.();
    child.stdout.on('data', chunk => {
      const data = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
      total += data.length;
      if (total > expectedLength) {
        stopChild();
        finish(null);
        return;
      }
      chunks.push(data);
    });
    child.stdout.once('error', () => {
      stopChild();
      finish(null);
    });
    child.once('error', () => finish(null));
    child.once('close', code => {
      if (code !== 0 || total !== expectedLength) {
        finish(null);
        return;
      }
      const result = new Uint8Array(total);
      let position = 0;
      for (const chunk of chunks) {
        result.set(chunk, position);
        position += chunk.length;
      }
      const decoded = new TextDecoder('ascii').decode(result);
      for (let i = 0; i < decoded.length; i++) {
        if (keys.alphabet.indexOf(decoded[i]) < 0) {
          finish(null);
          return;
        }
      }
      finish(decoded);
    });
    child.stdin.once('error', () => {
      stopChild();
      finish(null);
    });
    try {
      child.stdin.end(packet);
    } catch {
      stopChild();
      finish(null);
    }
  });
}
let acceleratorInstancePromise = null;
async function getAcceleratorInstance() {
  if (!acceleratorInstancePromise) {
    acceleratorInstancePromise = readFile(new URL('../accelerator.wasm', import.meta.url))
      .then(bytes => WebAssembly.instantiate(bytes))
      .then(result => result.instance)
      .catch(() => null);
  }
  return acceleratorInstancePromise;
}
async function encodePayloadAlphabetWasm(bytes, keys) {
  const instance = await getAcceleratorInstance();
  if (!instance || !instance.exports || !instance.exports.memory ||
      typeof instance.exports.tdev_alloc !== 'function' ||
      typeof instance.exports.tdev_reset !== 'function' ||
      typeof instance.exports.tdev_encode !== 'function') return null;
  const ex = instance.exports;
  const alphabet = new TextEncoder().encode(keys.alphabet);
  const sbox = Uint8Array.from(keys.payloadSBox);
  const stream = keys.stream;
  const rc = getArxConstants();
  const config = Uint32Array.from([
    stream.W0, stream.W1, stream.W2, stream.W3,
    stream.dseed, stream.keyA, stream.keyB,
    rc.A1, rc.A2, rc.B1, rc.B2
  ]);
  const decoder = new TextDecoder('ascii');
  const parts = [];
  let previous = stream.dseed;
  const chunkSize = 65536;
  try {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const count = Math.min(chunkSize, bytes.length - offset);
      const pads = new Uint32Array(count);
      fillRandomWords(pads);
      ex.tdev_reset();
      const inputPtr = ex.tdev_alloc(count);
      const padsPtr = ex.tdev_alloc(count * 4);
      const alphabetPtr = ex.tdev_alloc(alphabet.length);
      const sboxPtr = ex.tdev_alloc(sbox.length);
      const configPtr = ex.tdev_alloc(config.length * 4);
      const outputPtr = ex.tdev_alloc(count * 2);
      if (!inputPtr || !padsPtr || !alphabetPtr || !sboxPtr || !configPtr || !outputPtr) return null;
      const memory = new Uint8Array(ex.memory.buffer);
      memory.set(bytes.subarray(offset, offset + count), inputPtr);
      memory.set(new Uint8Array(pads.buffer), padsPtr);
      memory.set(alphabet, alphabetPtr);
      memory.set(sbox, sboxPtr);
      new Uint32Array(ex.memory.buffer, configPtr, config.length).set(config);
      const nextPrevious = ex.tdev_encode(
        inputPtr, count, padsPtr, alphabetPtr, alphabet.length,
        sboxPtr, configPtr, offset, previous, outputPtr
      );
      if (nextPrevious === 0xffffffff || nextPrevious > 65536) return null;
      const encoded = new Uint8Array(ex.memory.buffer, outputPtr, count * 2).slice();
      parts.push(decoder.decode(encoded));
      previous = nextPrevious;
    }
    return parts.join('');
  } catch {
    return null;
  }
}
function payloadAlphabetMatchesBytes(encoded, bytes, keys) {
  if (typeof encoded !== 'string' || encoded.length !== bytes.length * 2) return false;

  const alphabetIndex = Object.create(null);
  for (let i = 0; i < keys.alphabet.length; i++) alphabetIndex[keys.alphabet[i]] = i;

  const inverseSBox = new Uint8Array(256);
  for (let i = 0; i < 256; i++) inverseSBox[keys.payloadSBox[i]] = i;

  const { W0, W1, W2, W3, dseed, keyA, keyB } = keys.stream;
  let previous = dseed;
  let cachedBlock = -1;
  let streamBytes = null;

  for (let i = 0; i < bytes.length; i++) {
    const high = alphabetIndex[encoded[i * 2]];
    const low = alphabetIndex[encoded[i * 2 + 1]];
    if (high === undefined || low === undefined) return false;

    const packed = high * 94 + low;
    const encodedByte = packed % 256;
    const shifted = inverseSBox[encodedByte];
    const block = Math.floor(i / 16);

    if (block !== cachedBlock) {
      streamBytes = streamBlock(W0, W1, W2, W3, block);
      cachedBlock = block;
    }

    const d = ((shifted - streamBytes[i % 16]) % 256 + 256) % 256;
    const position = i + 1;
    const mask = diffusionMask(keyA, keyB, position);
    const plain = ((d - mask - previous) % 256 + 256) % 256;
    if (plain !== bytes[i]) return false;

    previous = (previous + d * 31 + (position % 251) * 17 + dseed * 7) % 65537;
  }

  return true;
}

function payloadAlphabetHasValidShape(encoded, keys, inputLength) {
  if (typeof encoded !== 'string' || encoded.length !== inputLength * 2) return false;
  const allowed = new Set(keys.alphabet);
  for (let index = 0; index < encoded.length; index++) {
    if (!allowed.has(encoded[index])) return false;
  }
  return true;
}

async function encodePayloadAlphabet(bytes, keys) {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);

  if (input.length >= 32768) {
    if (input.length >= 262144) {
      const nativeOutput = await encodePayloadAlphabetNative(input, keys);
      if (nativeOutput !== null && payloadAlphabetHasValidShape(nativeOutput, keys, input.length)) {
        if (process.env.TDEV_VM_ENCODER_VERIFY !== '1' || payloadAlphabetMatchesBytes(nativeOutput, input, keys)) {
          return nativeOutput;
        }
      }
      if (process.env.TDEV_VM_ENCODER_REQUIRED === '1') {
        throw new Error('The required native payload encoder did not produce a valid payload.');
      }
    }

    const wasmOutput = await encodePayloadAlphabetWasm(input, keys);
    if (wasmOutput !== null && payloadAlphabetMatchesBytes(wasmOutput, input, keys)) return wasmOutput;
  }

  const jsOutput = encodePayloadAlphabetJs(input, keys);
  if (!payloadAlphabetMatchesBytes(jsOutput, input, keys)) {
    throw new Error('Payload encoder self-check failed before runtime generation.');
  }
  return jsOutput;
}
function encodePayloadAlphabetJs(bytes, keys) {
  const alphabetBytes = Uint8Array.from(keys.alphabet, character => character.charCodeAt(0));
  const sbox = keys.payloadSBox;
  const output = new Uint8Array(bytes.length * 2);
  const { W0, W1, W2, W3, dseed, keyA, keyB } = keys.stream;
  let prev = dseed;
  let ksCache = null;
  let ksBlockIdx = -1;
  for (let base = 0; base < bytes.length; base += 8192) {
    const count = Math.min(8192, bytes.length - base);
    const randomWords = new Uint32Array(count);
    if (globalThis.crypto && globalThis.crypto.getRandomValues) {
      globalThis.crypto.getRandomValues(randomWords);
    } else {
      randomFillSync(randomWords);
    }
    for (let j = 0; j < count; j++) {
      const i = base + j;
      const p1 = i + 1;
      const mm = diffusionMask(keyA, keyB, p1);
      const d = ((bytes[i] + mm + prev) % 256 + 256) % 256;
      prev = (prev + d * 31 + (p1 % 251) * 17 + dseed * 7) % 65537;
      const bIdx = Math.floor(i / 16);
      if (bIdx !== ksBlockIdx) { ksCache = streamBlock(W0, W1, W2, W3, bIdx); ksBlockIdx = bIdx; }
      const s = (d + ksCache[i % 16]) % 256; // additive stream (mạnh tương đương XOR, decode không cần bit-op)
      const enc = sbox[s];
      const maxPad = Math.floor((94 * 94 - 1 - enc) / 256);
      const packed = enc + (randomWords[j] % (maxPad + 1)) * 256;
      output[i * 2] = alphabetBytes[Math.floor(packed / 94)];
      output[i * 2 + 1] = alphabetBytes[packed % 94];
    }
  }
  return new TextDecoder('ascii').decode(output);
}
// Mã hoá byte hằng số — 3 vòng mask phụ thuộc (ci, bi)
export { DEFAULT_ARX_CONSTANTS, BUILD_CONTEXT, createBuildBootstrapErrorCodes, getBootstrapErrorCodes, createBuildArxConstants, getArxConstants, u32, bx32, add32, rotl32, arxHalf, arxBytesLE, streamBlock, diffusionMask, createPayloadAlphabet, createPayloadSBox, luaQuotedStringLiteral, luaFragmentedKey, luaEncodedBootstrapKey, createBootstrapAlphabet, encodeRuntimeByteStream, encodeBootstrapLiteral, encodeBootstrapLiteralPool, luaByteStringLiteral, luaEncodedIdentifierLiteral, fillRandomWords, getNativeEncoderPath, nativeRuntimeAvailable, makeNativePayloadPacket, NATIVE_ENCODER_TIMEOUT_MS, encodePayloadAlphabetNative, acceleratorInstancePromise, getAcceleratorInstance, encodePayloadAlphabetWasm, payloadAlphabetMatchesBytes, payloadAlphabetHasValidShape, encodePayloadAlphabet, encodePayloadAlphabetJs };
