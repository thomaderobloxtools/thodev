import { randomInt } from 'node:crypto';

const MAX_SIMPLE_SOURCE_BYTES = 500 * 1024;

function randomIdentifier() {
  const first = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const letters = first;
  const digits = '0123456789';
  let value = first[randomInt(0, first.length)];
  for (let index = 1; index < 8; index++) {
    const pool = randomInt(0, 5) === 0 ? letters : digits;
    value += pool[randomInt(0, pool.length)];
  }
  return value;
}

function createMatrix(rows = 7, columns = 38) {
  const cells = '@' + String.fromCharCode(36) + '~0123456789[]"' + "'" + String.fromCharCode(92);
  const prefix = ['@', String.fromCharCode(36), '~', '[', ']', '"', "'", String.fromCharCode(92)].join('');
  const firstRow = prefix + Array.from({ length: columns - prefix.length }, () => cells[randomInt(0, cells.length)]).join('');
  return [firstRow, ...Array.from({ length: rows - 1 }, () =>
    Array.from({ length: columns }, () => cells[randomInt(0, cells.length)]).join('')
  )].join('\n');
}
function encodePayload(source, seed, step) {
  const bytes = Buffer.from(source, 'utf8');
  let encoded = '';
  for (let index = 0; index < bytes.length; index++) {
    const key = (seed + index * step + (index % 7) * 13) % 256;
    const value = (bytes[index] + key) % 256;
    encoded += '\\' + String(value).padStart(3, '0');
  }
  return encoded;
}

export function obfuscateSimpleLua(source, options = {}) {
  if (typeof source !== 'string') {
    throw new TypeError('The source must be a string.');
  }

  if (!source.trim()) {
    throw new Error('The source code is empty.');
  }

  const sourceBytes = Buffer.byteLength(source, 'utf8');
  if (sourceBytes > MAX_SIMPLE_SOURCE_BYTES) {
    const error = new Error('The simple obfuscator accepts files up to 500 KB.');
    error.name = 'UserInputError';
    throw error;
  }

  const reportProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const seed = randomInt(1, 256);
  const step = randomInt(17, 240);
  const payload = encodePayload(source, seed, step);

  const names = Array.from({ length: 12 }, randomIdentifier);
  const [
    payloadName,
    matrixName,
    bufferName,
    indexName,
    stateName,
    byteName,
    keyName,
    sourceName,
    loaderName,
    chunkName,
    errorName,
    environmentName
  ] = names;

  const stateA = randomInt(11, 70);
  let stateB = randomInt(71, 130);
  while (stateB === stateA) stateB = randomInt(71, 130);

  reportProgress(18);

  const output = [
    'local ' + payloadName + ' = "' + payload + '"',
    'local ' + matrixName + ' = [=[' + createMatrix() + ']=]',
    'local ' + bufferName + ' = {}',
    'local ' + indexName + ' = 1',
    'local ' + stateName + ' = ' + stateA,
    'while ' + stateName + ' ~= 0 do',
    ' if ' + stateName + ' == ' + stateA + ' then',
    '  if ' + indexName + ' <= #' + payloadName + ' then',
    '   local ' + byteName + ' = string.byte(' + payloadName + ', ' + indexName + ')',
    '   local ' + keyName + ' = (' + seed + ' + (' + indexName + ' - 1) * ' + step + ' + (((' + indexName + ' - 1) % 7) * 13)) % 256',
    '   ' + bufferName + '[#' + bufferName + ' + 1] = string.char((' + byteName + ' - ' + keyName + ') % 256)',
    '   ' + stateName + ' = ' + stateB,
    '  else',
    '   ' + stateName + ' = 0',
    '  end',
    ' elseif ' + stateName + ' == ' + stateB + ' then',
    '  ' + indexName + ' = ' + indexName + ' + 1',
    '  ' + stateName + ' = ' + stateA,
    ' else',
    '  ' + stateName + ' = 0',
    ' end',
    'end',
    'local ' + sourceName + ' = table.concat(' + bufferName + ')',
    'local ' + environmentName,
    'if getfenv then ' + environmentName + ' = getfenv(1) else ' + environmentName + ' = _ENV end',
    'local ' + loaderName + ' = loadstring',
    'local ' + chunkName + ', ' + errorName,
    'if ' + loaderName + ' then',
    ' ' + chunkName + ', ' + errorName + ' = ' + loaderName + '(' + sourceName + ')',
    ' if ' + chunkName + ' and setfenv then setfenv(' + chunkName + ', ' + environmentName + ') end',
    'else',
    ' ' + chunkName + ', ' + errorName + ' = load(' + sourceName + ', nil, "t", ' + environmentName + ')',
    'end',
    'if not ' + chunkName + ' then error(' + errorName + ' or "Unable to load the protected chunk") end',
    chunkName + '(...)'
  ].join('\n');

  reportProgress(86);
  const result = output + '\n';
  reportProgress(100);
  return result;
}

export const SIMPLE_OBFUSCATOR_MAX_BYTES = MAX_SIMPLE_SOURCE_BYTES;
, '~', '[', ']', '"', "'", String.fromCharCode(92)].join('');
  const firstRow = prefix + Array.from({ length: columns - prefix.length }, () => cells[randomInt(0, cells.length)]).join('');
  return [firstRow, ...Array.from({ length: rows - 1 }, () =>
    Array.from({ length: columns }, () => cells[randomInt(0, cells.length)]).join('')
  )].join('\n');
}

function encodePayload(source, seed, step) {
  const bytes = Buffer.from(source, 'utf8');
  let encoded = '';
  for (let index = 0; index < bytes.length; index++) {
    const key = (seed + index * step + (index % 7) * 13) % 256;
    const value = (bytes[index] + key) % 256;
    encoded += '\\' + String(value).padStart(3, '0');
  }
  return encoded;
}

export function obfuscateSimpleLua(source, options = {}) {
  if (typeof source !== 'string') {
    throw new TypeError('The source must be a string.');
  }

  if (!source.trim()) {
    throw new Error('The source code is empty.');
  }

  const sourceBytes = Buffer.byteLength(source, 'utf8');
  if (sourceBytes > MAX_SIMPLE_SOURCE_BYTES) {
    const error = new Error('The simple obfuscator accepts files up to 500 KB.');
    error.name = 'UserInputError';
    throw error;
  }

  const reportProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const seed = randomInt(1, 256);
  const step = randomInt(17, 240);
  const payload = encodePayload(source, seed, step);

  const names = Array.from({ length: 12 }, randomIdentifier);
  const [
    payloadName,
    matrixName,
    bufferName,
    indexName,
    stateName,
    byteName,
    keyName,
    sourceName,
    loaderName,
    chunkName,
    errorName,
    environmentName
  ] = names;

  const stateA = randomInt(11, 70);
  let stateB = randomInt(71, 130);
  while (stateB === stateA) stateB = randomInt(71, 130);

  reportProgress(18);

  const output = [
    'local ' + payloadName + ' = "' + payload + '"',
    'local ' + matrixName + ' = [=[' + createMatrix() + ']=]',
    'local ' + bufferName + ' = {}',
    'local ' + indexName + ' = 1',
    'local ' + stateName + ' = ' + stateA,
    'while ' + stateName + ' ~= 0 do',
    ' if ' + stateName + ' == ' + stateA + ' then',
    '  if ' + indexName + ' <= #' + payloadName + ' then',
    '   local ' + byteName + ' = string.byte(' + payloadName + ', ' + indexName + ')',
    '   local ' + keyName + ' = (' + seed + ' + (' + indexName + ' - 1) * ' + step + ' + (((' + indexName + ' - 1) % 7) * 13)) % 256',
    '   ' + bufferName + '[#' + bufferName + ' + 1] = string.char((' + byteName + ' - ' + keyName + ') % 256)',
    '   ' + stateName + ' = ' + stateB,
    '  else',
    '   ' + stateName + ' = 0',
    '  end',
    ' elseif ' + stateName + ' == ' + stateB + ' then',
    '  ' + indexName + ' = ' + indexName + ' + 1',
    '  ' + stateName + ' = ' + stateA,
    ' else',
    '  ' + stateName + ' = 0',
    ' end',
    'end',
    'local ' + sourceName + ' = table.concat(' + bufferName + ')',
    'local ' + environmentName,
    'if getfenv then ' + environmentName + ' = getfenv(1) else ' + environmentName + ' = _ENV end',
    'local ' + loaderName + ' = loadstring',
    'local ' + chunkName + ', ' + errorName,
    'if ' + loaderName + ' then',
    ' ' + chunkName + ', ' + errorName + ' = ' + loaderName + '(' + sourceName + ')',
    ' if ' + chunkName + ' and setfenv then setfenv(' + chunkName + ', ' + environmentName + ') end',
    'else',
    ' ' + chunkName + ', ' + errorName + ' = load(' + sourceName + ', nil, "t", ' + environmentName + ')',
    'end',
    'if not ' + chunkName + ' then error(' + errorName + ' or "Unable to load the protected chunk") end',
    chunkName + '(...)'
  ].join('\n');

  reportProgress(86);
  const result = output + '\n';
  reportProgress(100);
  return result;
}

export const SIMPLE_OBFUSCATOR_MAX_BYTES = MAX_SIMPLE_SOURCE_BYTES;
