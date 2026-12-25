import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomFillSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const binary = process.argv[2];
assert.ok(binary, 'Pass the native encoder executable path as the first argument.');

function shuffle(values) {
  const result = values.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function rotl32(x, n) { return (x << n | x >>> (32 - n)) >>> 0; }
function arxHalf(w0, w1, w2, w3, rc1, rc2) {
  w0 = (w0 + w1 + rc1) >>> 0;
  w3 = rotl32((w3 ^ w0) >>> 0, 16);
  w2 = (w2 + w3 + rc2) >>> 0;
  w1 = rotl32((w1 ^ w2) >>> 0, 12);
  return [w0, w1, w2, w3];
}
function streamBlock(keys, block) {
  let [w0, w1, w2, w3] = [keys.W0, keys.W1, (keys.W2 + block * 65579) >>> 0, keys.W3];
  [w0, w1, w2, w3] = arxHalf(w0, w1, w2, w3, keys.A1, keys.A2);
  [w0, w1, w2, w3] = arxHalf(w0, w1, w2, w3, keys.B1, keys.B2);
  return [w0, w1, w2, w3].flatMap(w => [w & 255, (w >>> 8) & 255, (w >>> 16) & 255, (w >>> 24) & 255]);
}
function referenceEncode(bytes, pads, keys) {
  const alphabetBytes = Uint8Array.from(keys.alphabet, c => c.charCodeAt(0));
  const output = new Uint8Array(bytes.length * 2);
  let previous = keys.dseed, cachedBlock = -1, stream = null;
  for (let i = 0; i < bytes.length; i++) {
    const p1 = i + 1, p251 = p1 % 251;
    const mask = (keys.keyA + ((p1 % 65536) * 31) % 256 + (((p251 * p251) % 251 * keys.keyB) % 251)) % 256;
    const d = (bytes[i] + mask + previous) % 256;
    previous = (previous + d * 31 + p251 * 17 + keys.dseed * 7) % 65537;
    const block = Math.floor(i / 16);
    if (block !== cachedBlock) { stream = streamBlock(keys, block); cachedBlock = block; }
    const encoded = keys.sbox[(d + stream[i % 16]) % 256];
    const maxPad = Math.floor((94 * 94 - 1 - encoded) / 256);
    const packed = encoded + (pads[i] % (maxPad + 1)) * 256;
    output[i * 2] = alphabetBytes[Math.floor(packed / 94)];
    output[i * 2 + 1] = alphabetBytes[packed % 94];
  }
  return Buffer.from(output);
}
function buildPacket(bytes) {
  const pads = new Uint32Array(bytes.length);
  randomFillSync(new Uint8Array(pads.buffer));
  const alphabet = shuffle(Array.from({ length: 94 }, (_, i) => String.fromCharCode(i + 33))).join('');
  const sbox = shuffle(Array.from({ length: 256 }, (_, i) => i));
  const keys = {
    W0: randomInt(0, 0x100000000), W1: randomInt(0, 0x100000000),
    W2: randomInt(0, 0x100000000), W3: randomInt(0, 0x100000000),
    dseed: randomInt(0, 0x100000000), keyA: randomInt(0, 0x100000000), keyB: randomInt(0, 0x100000000),
    A1: randomInt(0, 0x100000000), A2: randomInt(0, 0x100000000),
    B1: randomInt(0, 0x100000000), B2: randomInt(0, 0x100000000),
    alphabet, sbox
  };
  const config = [keys.W0, keys.W1, keys.W2, keys.W3, keys.dseed, keys.keyA, keys.keyB, keys.A1, keys.A2, keys.B1, keys.B2];
  const packet = Buffer.alloc(12 + bytes.length + pads.byteLength + alphabet.length + sbox.length + config.length * 4);
  packet.write('TDV2', 0, 'ascii');
  packet.writeUInt32LE(bytes.length, 4);
  packet.writeUInt32LE(alphabet.length, 8);
  let offset = 12;
  bytes.copy(packet, offset); offset += bytes.length;
  Buffer.from(pads.buffer).copy(packet, offset); offset += pads.byteLength;
  Buffer.from(alphabet, 'ascii').copy(packet, offset); offset += alphabet.length;
  Buffer.from(sbox).copy(packet, offset); offset += sbox.length;
  config.forEach((value, i) => packet.writeUInt32LE(value >>> 0, offset + i * 4));
  return { packet, pads, keys };
}
function runOne(length) {
  const bytes = randomBytes(length);
  const { packet, pads, keys } = buildPacket(bytes);
  const expected = referenceEncode(bytes, pads, keys);
  const result = spawnSync(binary, [], { input: packet, maxBuffer: length * 3 + 1024, timeout: 60000 });
  assert.equal(result.status, 0, 'Native encoder failed for ' + length + ' bytes: ' + (result.stderr || result.error?.message || 'unknown error'));
  assert.equal(result.stdout.length, length * 2);
  assert.deepEqual(result.stdout, expected, 'Native encoder diverges from JavaScript reference at ' + length + ' bytes');
  process.stdout.write('PASS native-parity ' + length + ' bytes\n');
}
for (const size of [1, 15, 16, 17, 65537, 1024 * 1024]) runOne(size);
const invalid = spawnSync(binary, [], { input: Buffer.from('BAD!') });
assert.notEqual(invalid.status, 0, 'Native encoder must reject malformed packets.');
process.stdout.write('PASS malformed-packet-rejected\n');
