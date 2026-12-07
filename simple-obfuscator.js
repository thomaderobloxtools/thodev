import { randomInt } from 'node:crypto';

const MAX_SIMPLE_SOURCE_BYTES = 500 * 1024;
const DECODE_BLOCK_SIZE = 128;
const STREAM_MODULUS = 65521;
const HASH_MODULUS = 2147483629;
const HASH_SECOND_MODULUS = 2147483587;
const OUTPUT_HEADER = '--// Obfuscator by thodev 1.1 [thodev.site]';
const SYMBOLS = ['@', '$', '[', ']', '!', '#', '%', '&', '(', ')', '+', '-', '0', '1', 'x', '2'];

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

function randomUniqueIntegers(count, minimum, maximum) {
  const values = new Set();
  while (values.size < count) values.add(randomInt(minimum, maximum));
  return Array.from(values);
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
  const symbolMapLiteral = '{' + symbolCodes.map((code, index) => '[' + code + ']=' + index).join(',') + '}';

  return {
    high,
    low,
    highInverseLiteral: '{' + highInverse.join(',') + '}',
    lowInverseLiteral: '{' + lowInverse.join(',') + '}',
    symbolCodes,
    symbolMapLiteral
  };
}

function hiddenLuaErrorStatement(message) {
  const bytes = Buffer.from(message, 'utf8');
  const key = randomInt(1, 256);
  const step = randomInt(1, 256);
  const expressions = Array.from(bytes, (value, index) => {
    const offset = index * step;
    return '(' + (value + key + offset) + '-' + key + '-' + offset + ')%256';
  });
  return 'error(string.char(' + expressions.join(',') + '))';
}

function lz77Compress(bytes) {
  const length = bytes.length;
  const heads = new Int32Array(65536);
  const previous = new Int32Array(length);
  heads.fill(-1);
  previous.fill(-1);
  const output = [];
  const hash4 = index => (((bytes[index] << 16) ^ (bytes[index + 1] << 8) ^ bytes[index + 2] ^ (bytes[index + 3] << 4)) & 65535);
  const flushLiterals = (start, end) => {
    let cursor = start;
    while (cursor < end) {
      const count = Math.min(128, end - cursor);
      output.push(count - 1);
      for (let offset = 0; offset < count; offset++) output.push(bytes[cursor + offset]);
      cursor += count;
    }
  };

  let literalStart = 0;
  let cursor = 0;
  while (cursor < length) {
    let bestLength = 0;
    let bestDistance = 0;
    if (cursor + 4 <= length) {
      const hash = hash4(cursor);
      let candidate = heads[hash];
      let steps = 0;
      const maxLength = Math.min(131, length - cursor);
      while (candidate !== -1 && cursor - candidate <= 65536 && steps < 32) {
        if (bytes[candidate] === bytes[cursor] && bytes[candidate + 1] === bytes[cursor + 1]) {
          let matchLength = 2;
          while (matchLength < maxLength && bytes[candidate + matchLength] === bytes[cursor + matchLength]) matchLength++;
          if (matchLength >= 4 && matchLength > bestLength) {
            bestLength = matchLength;
            bestDistance = cursor - candidate;
            if (matchLength === 131) break;
          }
        }
        candidate = previous[candidate];
        steps++;
      }
      if (bestLength >= 4) {
        flushLiterals(literalStart, cursor);
        const distance = bestDistance - 1;
        output.push(128 + bestLength - 4, (distance >>> 8) & 255, distance & 255);
        for (let offset = 0; offset < bestLength; offset++) {
          const position = cursor + offset;
          if (position + 4 <= length) {
            const key = hash4(position);
            previous[position] = heads[key];
            heads[key] = position;
          }
        }
        cursor += bestLength;
        literalStart = cursor;
        continue;
      }
      previous[cursor] = heads[hash];
      heads[hash] = cursor;
    }
    cursor++;
  }
  flushLiterals(literalStart, length);
  return Uint8Array.from(output);
}

function encodePayload(bytes, matrix, keys, schedules, initialStreamState, hashParameters) {
  const output = Buffer.allocUnsafe(bytes.length * 2);
  const [seedHigh, stepHigh, saltHigh, seedLow, stepLow, saltLow] = keys;
  const [highSchedule, lowSchedule] = schedules;
  let streamState = initialStreamState;
  let integrityHash = 19;
  let integrityHash2 = hashParameters.seed;

  for (let index = 0; index < bytes.length; index++) {
    const value = bytes[index];
    const highKey = (
      seedHigh + index * stepHigh + (index % 11) * saltHigh +
      highSchedule[index % 16] + (streamState % 16)
    ) % 16;
    const lowKey = (
      seedLow + index * stepLow + (index % 7) * saltLow +
      lowSchedule[(index * 5) % 16] + (Math.floor(streamState / 16) % 16)
    ) % 16;
    const encodedHigh = matrix.high[((value >> 4) + highKey) & 15];
    const encodedLow = matrix.low[((value & 15) + lowKey) & 15];
    const offset = index * 2;
    output[offset] = matrix.symbolCodes[encodedHigh];
    output[offset + 1] = matrix.symbolCodes[encodedLow];

    streamState = (
      streamState * 33 + value +
      highSchedule[index % 16] +
      lowSchedule[(index * 5) % 16] +
      (index % 251)
    ) % STREAM_MODULUS;
    integrityHash = (integrityHash * 257 + value + (index % 251)) % HASH_MODULUS;
    integrityHash2 = (integrityHash2 * hashParameters.multiplier + value + (((index + 1) * hashParameters.salt) % HASH_SECOND_MODULUS)) % HASH_SECOND_MODULUS;
  }

  return { payload: output.toString('ascii'), integrityHash, integrityHash2 };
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
  const schedules = [
    Array.from({ length: 16 }, () => randomInt(0, 15)),
    Array.from({ length: 16 }, () => randomInt(0, 15))
  ];
  const initialStreamState = randomInt(1, STREAM_MODULUS - 1);
  const matrix = createNibbleMatrix();
  const originalBytes = Buffer.from(source, 'utf8');
  const compressedBytes = lz77Compress(originalBytes);
  const minimumSaving = Math.max(8, Math.ceil(originalBytes.length * 0.015));
  const useCompression = compressedBytes.length + minimumSaving <= originalBytes.length;
  const payloadBytes = useCompression ? compressedBytes : originalBytes;
  const hashParameters = {
    seed: randomInt(1, HASH_SECOND_MODULUS - 1),
    multiplier: randomInt(257, 65521),
    salt: randomInt(1, 65521)
  };
  const encoded = encodePayload(payloadBytes, matrix, keys, schedules, initialStreamState, hashParameters);
  const payload = encoded.payload;
  const expectedHash = encoded.integrityHash;
  const expectedHash2 = encoded.integrityHash2;

  const names = Array.from({ length: 23 }, randomIdentifier);
  const [
    payloadName, highMatrixName, lowMatrixName, symbolMapName,
    highScheduleName, lowScheduleName, vmProgramName, vmPositionName,
    vmActiveName, vmOpcodeName, decodedName, blockName, positionName,
    byteIndexName, firstName, secondName, highName, lowName,
    valueName, streamStateName, hashName, environmentName, loaderName
  ] = names;
  const chunkEndName = randomIdentifier();
  const sourceName = randomIdentifier();
  const chunkName = randomIdentifier();
  const hashTwoName = randomIdentifier();
  const compressedName = randomIdentifier();
  const decompressedBytesName = randomIdentifier();
  const decompressedPartsName = randomIdentifier();
  const readCursorName = randomIdentifier();
  const writtenCountName = randomIdentifier();
  const controlByteName = randomIdentifier();
  const runLengthName = randomIdentifier();
  const distanceName = randomIdentifier();

  const vmOpcodes = randomUniqueIntegers(4, 101, 997);
  const [opCheck, opRead, opFlush, opAdvance] = vmOpcodes;
  const [seedHigh, stepHigh, saltHigh, seedLow, stepLow, saltLow] = keys;
  const [highSchedule, lowSchedule] = schedules;
  const vmHandlers = shuffle([
    {
      opcode: opCheck,
      statements: [
        'if #' + payloadName + '%2~=0 then',
        hiddenLuaErrorStatement('Invalid symbol payload'),
        'end',
        vmPositionName + '=' + vmPositionName + '+1'
      ]
    },
    {
      opcode: opRead,
      statements: [
        'local ' + chunkEndName + '=' + positionName + '+' + (DECODE_BLOCK_SIZE * 2 - 1),
        'if ' + chunkEndName + '>#' + payloadName + ' then',
        chunkEndName + '=#' + payloadName,
        'end',
        'while ' + positionName + '<=' + chunkEndName + ' do',
        'local ' + firstName + '=' + symbolMapName + '[string.byte(' + payloadName + ',' + positionName + ')]',
        'local ' + secondName + '=' + symbolMapName + '[string.byte(' + payloadName + ',' + positionName + '+1)]',
        'local ' + highName + '=(' + highMatrixName + '[' + firstName + '+1]-(' + seedHigh + '+' + byteIndexName + '*' + stepHigh + '+((' + byteIndexName + '%11)*' + saltHigh + ')+' + highScheduleName + '[(' + byteIndexName + '%16)+1]+(' + streamStateName + '%16))+16)%16',
        'local ' + lowName + '=(' + lowMatrixName + '[' + secondName + '+1]-(' + seedLow + '+' + byteIndexName + '*' + stepLow + '+((' + byteIndexName + '%7)*' + saltLow + ')+' + lowScheduleName + '[((' + byteIndexName + '*5)%16)+1]+(math.floor(' + streamStateName + '/16)%16))+16)%16',
        'local ' + valueName + '=' + highName + '*16+' + lowName,
        blockName + '[#' + blockName + '+1]=' + valueName,
        streamStateName + '=' + streamStateName + '*33+' + valueName + '+' + highScheduleName + '[(' + byteIndexName + '%16)+1]+' + lowScheduleName + '[((' + byteIndexName + '*5)%16)+1]+(' + byteIndexName + '%251);' + streamStateName + '=' + streamStateName + '%' + STREAM_MODULUS,
        hashName + '=' + hashName + '*257+' + valueName + '+(' + byteIndexName + '%251);' + hashName + '=' + hashName + '%' + HASH_MODULUS,
        hashTwoName + '=' + hashTwoName + '*' + hashParameters.multiplier + '+' + valueName + '+(((' + byteIndexName + '+1)*' + hashParameters.salt + ')%' + HASH_SECOND_MODULUS + ');' + hashTwoName + '=' + hashTwoName + '%' + HASH_SECOND_MODULUS,
        positionName + '=' + positionName + '+2',
        byteIndexName + '=' + byteIndexName + '+1',
        'end',
        vmPositionName + '=' + vmPositionName + '+1'
      ]
    },
    {
      opcode: opFlush,
      statements: [
        'if #' + blockName + '>0 then',
        decodedName + '[#' + decodedName + '+1]=string.char((table.unpack or unpack)(' + blockName + ',1,#' + blockName + '))',
        blockName + '={}',
        'end',
        vmPositionName + '=' + vmPositionName + '+1'
      ]
    },
    {
      opcode: opAdvance,
      statements: [
        'if ' + positionName + '>#' + payloadName + ' then',
        vmActiveName + '=0',
        'else',
        vmPositionName + '=2',
        'end'
      ]
    }
  ]);

  const sealProgramName = randomIdentifier();
  const sealPositionName = randomIdentifier();
  const sealActiveName = randomIdentifier();
  const sealOpcodeName = randomIdentifier();
  const sealOpcodes = randomUniqueIntegers(3, 101, 997);
  const [sealCheckOpcode, sealAssembleOpcode, sealHaltOpcode] = sealOpcodes;
  const sealHandlers = shuffle([
    {
      opcode: sealCheckOpcode,
      statements: [
        'if ' + hashName + '~=' + expectedHash + ' or ' + hashTwoName + '~=' + expectedHash2 + ' then',
        hiddenLuaErrorStatement('Symbol payload integrity check failed'),
        'end',
        sealPositionName + '=' + sealPositionName + '+1'
      ]
    },
    {
      opcode: sealAssembleOpcode,
      statements: [
        sourceName + '=table.concat(' + decodedName + ')',
        sealPositionName + '=' + sealPositionName + '+1'
      ]
    },
    {
      opcode: sealHaltOpcode,
      statements: [sealActiveName + '=0']
    }
  ]);

  reportProgress(18);

  const statements = [
    'local ' + payloadName + '="' + payload + '"',
    'local ' + highMatrixName + '=' + matrix.highInverseLiteral,
    'local ' + lowMatrixName + '=' + matrix.lowInverseLiteral,
    'local ' + symbolMapName + '=' + matrix.symbolMapLiteral,
    'local ' + highScheduleName + '={' + highSchedule.join(',') + '}',
    'local ' + lowScheduleName + '={' + lowSchedule.join(',') + '}',
    'local ' + vmProgramName + '={' + vmOpcodes.join(',') + '}',
    'local ' + vmPositionName + '=1',
    'local ' + vmActiveName + '=1',
    'local ' + decodedName + '={}',
    'local ' + blockName + '={}',
    'local ' + positionName + '=1',
    'local ' + byteIndexName + '=0',
    'local ' + streamStateName + '=' + initialStreamState,
    'local ' + hashName + '=19',
    'local ' + hashTwoName + '=' + hashParameters.seed,
    'local ' + sourceName,
    'while ' + vmActiveName + '~=0 do',
    'local ' + vmOpcodeName + '=' + vmProgramName + '[' + vmPositionName + ']'
  ];

  for (let index = 0; index < vmHandlers.length; index++) {
    const handler = vmHandlers[index];
    statements.push((index === 0 ? 'if ' : 'elseif ') + vmOpcodeName + '==' + handler.opcode + ' then');
    statements.push(...handler.statements);
  }

  statements.push('else', vmActiveName + '=0', 'end', 'end');
  statements.push(
    'local ' + sealProgramName + '={' + sealOpcodes.join(',') + '}',
    'local ' + sealPositionName + '=1',
    'local ' + sealActiveName + '=1',
    'while ' + sealActiveName + '~=0 do',
    'local ' + sealOpcodeName + '=' + sealProgramName + '[' + sealPositionName + ']'
  );
  for (let index = 0; index < sealHandlers.length; index++) {
    const handler = sealHandlers[index];
    statements.push((index === 0 ? 'if ' : 'elseif ') + sealOpcodeName + '==' + handler.opcode + ' then');
    statements.push(...handler.statements);
  }
  statements.push('else', sealActiveName + '=0', 'end', 'end');
  statements.push(decodedName + '=nil', blockName + '=nil');
  if (useCompression) {
    statements.push(
      'local ' + compressedName + '=' + sourceName,
      sourceName + '=nil',
      'local ' + decompressedBytesName + '={}',
      'local ' + readCursorName + '=1;local ' + writtenCountName + '=0',
      'local ' + controlByteName + ';local ' + runLengthName + ';local ' + distanceName,
      'while ' + readCursorName + '<=#' + compressedName + ' do',
      controlByteName + '=string.byte(' + compressedName + ',' + readCursorName + ');' + readCursorName + '=' + readCursorName + '+1',
      'if ' + controlByteName + '<128 then',
      runLengthName + '=' + controlByteName + '+1',
      'if ' + readCursorName + '+' + runLengthName + '-1>#' + compressedName + ' or ' + writtenCountName + '+' + runLengthName + '>' + originalBytes.length + ' then ' + hiddenLuaErrorStatement('Invalid compressed payload') + ' end',
      'for __lzI=1,' + runLengthName + ' do ' + writtenCountName + '=' + writtenCountName + '+1;' + decompressedBytesName + '[' + writtenCountName + ']=string.byte(' + compressedName + ',' + readCursorName + ');' + readCursorName + '=' + readCursorName + '+1 end',
      'else',
      'if ' + readCursorName + '+1>#' + compressedName + ' then ' + hiddenLuaErrorStatement('Invalid compressed payload') + ' end',
      distanceName + '=string.byte(' + compressedName + ',' + readCursorName + ')*256+string.byte(' + compressedName + ',' + readCursorName + '+1)+1',
      readCursorName + '=' + readCursorName + '+2;' + runLengthName + '=' + controlByteName + '-124',
      'if ' + distanceName + '>' + writtenCountName + ' or ' + writtenCountName + '+' + runLengthName + '>' + originalBytes.length + ' then ' + hiddenLuaErrorStatement('Invalid compressed payload') + ' end',
      'for __lzI=1,' + runLengthName + ' do ' + writtenCountName + '=' + writtenCountName + '+1;' + decompressedBytesName + '[' + writtenCountName + ']=' + decompressedBytesName + '[' + writtenCountName + '-' + distanceName + '] end',
      'end',
      'end',
      'if ' + writtenCountName + '~=' + originalBytes.length + ' then ' + hiddenLuaErrorStatement('Invalid compressed payload') + ' end',
      'local ' + decompressedPartsName + '={};for __lzStart=1,' + writtenCountName + ',64 do local __lzEnd=__lzStart+63;if __lzEnd>' + writtenCountName + ' then __lzEnd=' + writtenCountName + ' end;' + decompressedPartsName + '[#' + decompressedPartsName + '+1]=string.char((table.unpack or unpack)(' + decompressedBytesName + ',__lzStart,__lzEnd)) end',
      sourceName + '=table.concat(' + decompressedPartsName + ')',
      compressedName + '=nil;' + decompressedBytesName + '=nil;' + decompressedPartsName + '=nil;' + readCursorName + '=nil;' + writtenCountName + '=nil;' + controlByteName + '=nil;' + runLengthName + '=nil;' + distanceName + '=nil'
    );
  }
  statements.push(
    'local ' + environmentName + '=getfenv and getfenv(1) or _ENV',
    'local ' + loaderName + '=loadstring',
    'local ' + chunkName,
    'if ' + loaderName + ' and setfenv then',
    chunkName + '=' + loaderName + '(' + sourceName + ')',
    'if ' + chunkName + ' then setfenv(' + chunkName + ',' + environmentName + ') end',
    'else',
    chunkName + '=load(' + sourceName + ',nil,"t",' + environmentName + ')',
    'end',
    sourceName + '=nil',
    'if not ' + chunkName + ' then ' + hiddenLuaErrorStatement('Unable to load protected chunk') + ' end',
    'return ' + chunkName + '(...)'
  );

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
