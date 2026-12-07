import { obfuscateLua } from './obfuscator.js';

const MAX_SIMPLE_SOURCE_BYTES = 500 * 1024;

export async function obfuscateSimpleLua(source, options = {}) {
  if (typeof source !== 'string') {
    throw new TypeError('Source code must be a string.');
  }
  if (!source.trim()) {
    const error = new Error('Source code is empty.');
    error.name = 'UserInputError';
    throw error;
  }
  if (Buffer.byteLength(source, 'utf8') > MAX_SIMPLE_SOURCE_BYTES) {
    const error = new Error('The simple obfuscator accepts files up to 500 KB.');
    error.name = 'UserInputError';
    throw error;
  }
  return obfuscateLua(source, { ...options, profile: 'simple', runtimeProtection: true });
}

export const SIMPLE_OBFUSCATOR_MAX_BYTES = MAX_SIMPLE_SOURCE_BYTES;
