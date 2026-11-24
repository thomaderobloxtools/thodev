'use strict';

function randomInteger(minimum, maximum) {
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    const array = new Uint32Array(1);
    globalThis.crypto.getRandomValues(array);
    return minimum + (array[0] % (maximum - minimum + 1));
  }
  return minimum + Math.floor(Math.random() * (maximum - minimum + 1));
}

function xorByte(first, second) {
  let result = 0, bitValue = 1, left = first, right = second;
  for (let i = 0; i < 8; i += 1) {
    if ((left % 2) !== (right % 2)) result += bitValue;
    left = Math.floor(left / 2);
    right = Math.floor(right / 2);
    bitValue *= 2;
  }
  return result;
}

function xorInt(first, second) {
  let result = 0, bitValue = 1, left = first, right = second;
  while (left > 0 || right > 0) {
    if ((left % 2) !== (right % 2)) result += bitValue;
    left = Math.floor(left / 2);
    right = Math.floor(right / 2);
    bitValue *= 2;
    if (bitValue > 9007199254740992) break;
  }
  return result;
}

function stringToUtf8Bytes(value) {
  return Array.from(value, c => c.charCodeAt(0));
}

function unicodeTextToLuaByteString(value) {
  const bytes = new TextEncoder().encode(value);
  return Array.from(bytes, b => String.fromCharCode(b)).join('');
}

class LuaToolError extends Error {
  constructor(message, line, column) {
    super(message);
    this.name = 'LuaToolError';
    this.line = line || 1;
    this.column = column || 1;
  }
}

function raiseTokenError(token, message) {
  throw new LuaToolError(message, token.line, token.col);
}

function isLuaTruthy(value) {
  return value !== null && value !== false && value !== undefined;
}

module.exports = {
  randomInteger,
  xorByte,
  xorInt,
  stringToUtf8Bytes,
  unicodeTextToLuaByteString,
  LuaToolError,
  raiseTokenError,
  isLuaTruthy
};
