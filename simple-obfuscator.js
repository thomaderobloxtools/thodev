import { randomInt } from 'node:crypto';

const MAX_SIMPLE_SOURCE_BYTES = 500 * 1024;
const DECODE_BLOCK_SIZE = 128;

function randomIdentifier() {
  const first = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const digits = '0123456789';
  let value = first[randomInt(0, first.length)];
  for (let index = 1; index < 8; index++) {
    const pool = randomInt(0, 5) === 0 ? first : digits;
    value += pool[randomInt(0, pool.length)];
  }
  return value;
}

function createSubstitutionMatrix() {
  const permutation = Array.from({ length: 256 }, (_, index) => index);
  for (let index = permutation.length - 1; index > 0; index--) {
    const other = randomInt(0, index + 1);
    [permutation[index], permutation[other]] = [permutation[other], permutation[index]];
  }

  const inverse = new Array(256);
  for (let index = 0; index < permutation.length; index++) {
    inverse[permutation[index]] = index;
  }

  return {
    permutation,
    inverseLiteral: '{' + inverse.join(',') + '}'
  };
}

function createMatrixNoise(rows = 7, columns = 38) {
  const cells = '@$~0123456789[]"' + "'" + String.fromCharCode(92);
  const prefix = ['@', '$', '~', '[', ']', '"', "'", String.fromCharCode(92)].join('');
  const firstRow = prefix + Array.from(
    { length: columns - prefix.length },
    () => cells[randomInt(0, cells.length)]
  ).join('');
  return [firstRow, ...Array.from({ length: rows - 1 }, () =>
    Array.from({ length: columns }, () => cells[randomInt(0, cells.length)]).join('')
  )].join('\n');
}

function modularInverse256(value) {
  for (let candidate = 1; candidate < 256; candidate += 2) {
    if ((value * candidate) % 256 === 1) return candidate;
  }
  throw new Error('Unable to create a reversible byte multiplier.');
}

function encodePayload(source, seed, step, salt, multiplier, permutation) {
  const bytes = Buffer.from(source, 'utf8');
  const escapes = Array.from({ length: 256 }, (_, value) =>
    '\\' + String(value).padStart(3, '0')
  );
  let encoded = '';

  for (let index = 0; index < bytes.length; index++) {
    const key = (seed + index * step + (index % 7) * salt) % 256;
    const mixed = (bytes[index] * multiplier + key) % 256;
    encoded += escapes[permutation[mixed]];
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
  const step = randomInt(1, 256);
  const salt = randomInt(1, 256);
  const multiplier = randomInt(0, 128) * 2 + 1;
  const inverseMultiplier = modularInverse256(multiplier);
  const matrix = createSubstitutionMatrix();
  const payload = encodePayload(source, seed, step, salt, multiplier, matrix.permutation);

  const names = Array.from({ length: 17 }, randomIdentifier);
  const [
    payloadName,
    matrixName,
    noiseName,
    bufferName,
    blockName,
    indexName,
    stateName,
    byteName,
    keyName,
    mappedName,
    sourceName,
    environmentName,
    loaderName,
    chunkName,
    errorName,
    unpackerName,
    positionName
  ] = names;

  const stateA = randomInt(11, 70);
  let stateB = randomInt(71, 130);
  while (stateB === stateA) stateB = randomInt(71, 130);

  reportProgress(18);

  const output = [
    'local ' + payloadName + ' = "' + payload + '"',
    'local ' + matrixName + ' = ' + matrix.inverseLiteral,
    'local ' + noiseName + ' = [=[' + createMatrixNoise() + ']=]',
    'local ' + bufferName + ' = {}',
    'local ' + blockName + ' = {}',
    'local ' + indexName + ' = 1',
    'local ' + stateName + ' = ' + stateA,
    'local ' + unpackerName + ' = table.unpack or unpack',
    'while ' + stateName + ' ~= 0 do',
    ' if ' + stateName + ' == ' + stateA + ' then',
    '  if ' + indexName + ' <= #' + payloadName + ' then',
    '   local ' + positionName + ' = ' + indexName + ' + ' + (DECODE_BLOCK_SIZE - 1),
    '   if ' + positionName + ' > #' + payloadName + ' then ' + positionName + ' = #' + payloadName + ' end',
    '   for ' + byteName + ' = ' + indexName + ', ' + positionName + ' do',
    '    local ' + mappedName + ' = string.byte(' + payloadName + ', ' + byteName + ')',
    '    local ' + keyName + ' = (' + seed + ' + (' + byteName + ' - 1) * ' + step + ' + (((' + byteName + ' - 1) % 7) * ' + salt + ')) % 256',
    '    ' + blockName + '[#' + blockName + ' + 1] = ((' + matrixName + '[' + mappedName + ' + 1] - ' + keyName + ') * ' + inverseMultiplier + ') % 256',
    '   end',
    '   ' + bufferName + '[#' + bufferName + ' + 1] = string.char(' + unpackerName + '(' + blockName + ', 1, #' + blockName + '))',
    '   ' + blockName + ' = {}',
    '   ' + indexName + ' = ' + positionName + ' + 1',
    '   ' + stateName + ' = ' + stateB,
    '  else',
    '   ' + stateName + ' = 0',
    '  end',
    ' elseif ' + stateName + ' == ' + stateB + ' then',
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
    'return ' + chunkName + '(...)'
  ].join('\n');

  reportProgress(86);
  const result = output + '\n';
  reportProgress(100);
  return result;
}

export const SIMPLE_OBFUSCATOR_MAX_BYTES = MAX_SIMPLE_SOURCE_BYTES;
