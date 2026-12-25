const CHACHA_CONSTANTS = new Uint32Array([
  0x61707865, 0x3320646e, 0x79622d32, 0x6b206574
]);

function readUint32LE(bytes, offset) {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

function writeUint32LE(bytes, offset, value) {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >>> 8) & 255;
  bytes[offset + 2] = (value >>> 16) & 255;
  bytes[offset + 3] = (value >>> 24) & 255;
}

function rotateLeft(value, count) {
  return ((value << count) | (value >>> (32 - count))) >>> 0;
}

function quarterRound(state, a, b, c, d) {
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotateLeft((state[d] ^ state[a]) >>> 0, 16);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotateLeft((state[b] ^ state[c]) >>> 0, 12);
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotateLeft((state[d] ^ state[a]) >>> 0, 8);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotateLeft((state[b] ^ state[c]) >>> 0, 7);
}

function chacha20Block(key, nonce, counter) {
  const initial = new Uint32Array(16);
  initial.set(CHACHA_CONSTANTS, 0);
  for (let i = 0; i < 8; i++) initial[4 + i] = readUint32LE(key, i * 4);
  initial[12] = counter >>> 0;
  initial[13] = readUint32LE(nonce, 0);
  initial[14] = readUint32LE(nonce, 4);
  initial[15] = readUint32LE(nonce, 8);

  const state = initial.slice();
  for (let round = 0; round < 10; round++) {
    quarterRound(state, 0, 4, 8, 12);
    quarterRound(state, 1, 5, 9, 13);
    quarterRound(state, 2, 6, 10, 14);
    quarterRound(state, 3, 7, 11, 15);
    quarterRound(state, 0, 5, 10, 15);
    quarterRound(state, 1, 6, 11, 12);
    quarterRound(state, 2, 7, 8, 13);
    quarterRound(state, 3, 4, 9, 14);
  }

  const output = new Uint8Array(64);
  for (let i = 0; i < 16; i++) {
    writeUint32LE(output, i * 4, (state[i] + initial[i]) >>> 0);
  }
  return output;
}

export function chacha20Xor(input, key, nonce, initialCounter = 1) {
  if (!(input instanceof Uint8Array)) {
    throw new TypeError('ChaCha20 input must be a Uint8Array.');
  }
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new TypeError('ChaCha20 key must contain exactly 32 bytes.');
  }
  if (!(nonce instanceof Uint8Array) || nonce.length !== 12) {
    throw new TypeError('ChaCha20 nonce must contain exactly 12 bytes.');
  }
  if (!Number.isInteger(initialCounter) || initialCounter < 0 || initialCounter > 0xffffffff) {
    throw new RangeError('ChaCha20 counter must be an unsigned 32-bit integer.');
  }

  const output = new Uint8Array(input.length);
  let counter = initialCounter;
  for (let offset = 0; offset < input.length; offset += 64) {
    if (counter > 0xffffffff) {
      throw new RangeError('ChaCha20 counter exhausted.');
    }
    const block = chacha20Block(key, nonce, counter);
    const count = Math.min(64, input.length - offset);
    for (let i = 0; i < count; i++) output[offset + i] = input[offset + i] ^ block[i];
    counter++;
  }
  return output;
}
