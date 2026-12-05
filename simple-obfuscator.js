import { randomInt } from 'node:crypto';

const MAX_SIMPLE_SOURCE_BYTES = 500 * 1024;
const DECODE_BLOCK_SIZE = 128;
const OUTPUT_HEADER = '--// Obfuscator by thodev 1.0 [thodev.site]';
const SYMBOLS = ['@', '$', '[', ']'];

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

function shuffle(values) {
  const output = values.slice();
  for (let index = output.length - 1; index > 0; index--) {
    const other = randomInt(0, index + 1);
    [output[index], output[other]] = [output[other], output[index]];
  }
  return output;
}

function createNibbleMatrix() {
  const high = shuffle(Array.from({ length: 16 }, (_, index) => index));
  const low = shuffle(Array.from({ length: 16 }, (_, index) => index));
  const highInverse = new Array(16);
  const lowInverse = new Array(16);

  for (let index = 0; index < 16; index++) {
    highInverse[high[index]] = index;
    lowInverse[low[index]] = index;
  }

  const symbols = shuffle(SYMBOLS);
  const symbolCodes = symbols.map(value => value.charCodeAt(0));
  const symbolMap = '{' + symbolCodes.map((code, index) => '[' + code + ']=' + index).join(',') + '}';

  return {
    high,
    low,
    symbolCodes,
    highInverseLiteral: '{' + highInverse.join(',') + '}',
    lowInverseLiteral: '{' + lowInverse.join(',') + '}',
    symbolMapLiteral: symbolMap
  };
}

function encodePayload(source, matrix, keys) {
  const bytes = Buffer.from(source, 'utf8');
  const output = Buffer.allocUnsafe(bytes.length * 4);
  const [seedHigh, stepHigh, saltHigh, seedLow, stepLow, saltLow] = keys;
  const symbolCodes = matrix.symbolCodes;

  for (let index = 0; index < bytes.length; index++) {
    const value = bytes[index];
    const highKey = (seedHigh + index * stepHigh + (index % 11) * saltHigh) % 16;
    const lowKey = (seedLow + index * stepLow + (index % 7) * saltLow) % 16;
    const encodedHigh = matrix.high[((value >> 4) + highKey) & 15];
    const encodedLow = matrix.low[((value & 15) + lowKey) & 15];
    const offset = index * 4;

    output[offset] = symbolCodes[encodedHigh >> 2];
    output[offset + 1] = symbolCodes[encodedHigh & 3];
    output[offset + 2] = symbolCodes[encodedLow >> 2];
    output[offset + 3] = symbolCodes[encodedLow & 3];
  }

  return output.toString('ascii');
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
  const keys = [
    randomInt(0, 16), randomInt(1, 16), randomInt(1, 16),
    randomInt(0, 16), randomInt(1, 16), randomInt(1, 16)
  ];
  const matrix = createNibbleMatrix();
  const payload = encodePayload(source, matrix, keys);

  const names = Array.from({ length: 16 }, randomIdentifier);
  const [
    payloadName, highMatrixName, lowMatrixName, symbolMapName,
    bufferName, blockName, positionName, indexName, stateName,
    firstName, secondName, highName, lowName, environmentName,
    loaderName, chunkName
  ] = names;

  const stateA = randomInt(11, 70);
  let stateB = randomInt(71, 130);
  while (stateB === stateA) stateB = randomInt(71, 130);

  const [seedHigh, stepHigh, saltHigh, seedLow, stepLow, saltLow] = keys;

  reportProgress(18);

  const statements = [
    'local ' + payloadName + '="' + payload + '"',
    'local ' + highMatrixName + '=' + matrix.highInverseLiteral,
    'local ' + lowMatrixName + '=' + matrix.lowInverseLiteral,
    'local ' + symbolMapName + '=' + matrix.symbolMapLiteral,
    'local ' + bufferName + '={}',
    'local ' + blockName + '={}',
    'local ' + positionName + '=1',
    'local ' + indexName + '=0',
    'local ' + stateName + '=' + stateA,
    'while ' + stateName + '~=0 do',
    'if ' + stateName + '==' + stateA + ' then',
    'if ' + positionName + '<=#' + payloadName + ' then',
    'local ' + firstName + '=' + symbolMapName + '[string.byte(' + payloadName + ',' + positionName + ')]*4+' + symbolMapName + '[string.byte(' + payloadName + ',' + positionName + '+1)]',
    'local ' + secondName + '=' + symbolMapName + '[string.byte(' + payloadName + ',' + positionName + '+2)]*4+' + symbolMapName + '[string.byte(' + payloadName + ',' + positionName + '+3)]',
    'local ' + highName + '=(' + highMatrixName + '[' + firstName + '+1]-(' + seedHigh + '+' + indexName + '*' + stepHigh + '+((' + indexName + '%11)*' + saltHigh + '))%16)%16',
    'local ' + lowName + '=(' + lowMatrixName + '[' + secondName + '+1]-(' + seedLow + '+' + indexName + '*' + stepLow + '+((' + indexName + '%7)*' + saltLow + '))%16)%16',
    blockName + '[#' + blockName + '+1]=' + highName + '*16+' + lowName,
    positionName + '=' + positionName + '+4',
    indexName + '=' + indexName + '+1',
    'if #' + blockName + '>=' + DECODE_BLOCK_SIZE + ' or ' + positionName + '>#' + payloadName + ' then',
    bufferName + '[#' + bufferName + '+1]=string.char((table.unpack or unpack)(' + blockName + ',1,#' + blockName + '))',
    blockName + '={}',
    'end',
    stateName + '=' + stateB,
    'else',
    stateName + '=0',
    'end',
    'elseif ' + stateName + '==' + stateB + ' then',
    stateName + '=' + stateA,
    'else',
    stateName + '=0',
    'end',
    'end',
    'local ' + environmentName + '=getfenv and getfenv(1) or _ENV',
    'local ' + loaderName + '=loadstring',
    'local ' + chunkName,
    'if ' + loaderName + ' and setfenv then',
    chunkName + '=' + loaderName + '(table.concat(' + bufferName + '))',
    'if ' + chunkName + ' then setfenv(' + chunkName + ',' + environmentName + ') end',
    'else',
    chunkName + '=load(table.concat(' + bufferName + '),nil,"t",' + environmentName + ')',
    'end',
    'if not ' + chunkName + ' then error("Unable to load protected chunk") end',
    'return ' + chunkName + '(...)'
  ];

  reportProgress(86);
  const minifiedBody = statements.map((statement, index) => {
    if (index === 0) return statement;
    const previous = statements[index - 1];
    const opensBlock = previous === 'else' || previous.endsWith(' do') || previous.endsWith(' then');
    const closesBranch = statement === 'else' || statement === 'end' || statement.startsWith('elseif ');
    return (opensBlock || closesBranch ? ' ' : ';') + statement;
  }).join('');
  const result = OUTPUT_HEADER + '\n' + minifiedBody;
  reportProgress(100);
  return result;
}

export const SIMPLE_OBFUSCATOR_MAX_BYTES = MAX_SIMPLE_SOURCE_BYTES;
