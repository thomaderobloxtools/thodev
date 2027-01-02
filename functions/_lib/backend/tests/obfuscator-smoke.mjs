import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLua, createPayloadRegionAuthentication, assignOperandLayouts, validatePrototypeTree, randomizeConstantPool, encodePayloadBase94, decodePayloadBase94, transportPositionMask, calculateInstructionGuard, feistelDispatchByte, fuseSuperoperators } from '../obfuscator.js';
import { chacha20Xor } from '../payload-cipher.js';
import { createDownloadRequestSignal } from '../download-signal.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { normalizeInputCode } from '../input-normalizer.js';
import { formatOutputSize } from '../output-format.js';
import {
  LIGHT_JOB_LIMIT_BYTES,
  MEDIUM_JOB_LIMIT_BYTES,
  canStartJob,
  classifyJobSize,
  createRandomOutputFilename,
  workerResourceLimitsFor,
  parseMemoryGuardMb
} from '../bot-runtime-policy.js';

const luaBin = process.env.LUA_BIN || 'lua5.1';
const guardProbeTable = [101, 203, 307, 409, 503, 607, 701, 809, 907];
const guardProbe = calculateInstructionGuard(37, [1, 17, 255, 1024], 12, 987654321, guardProbeTable);
assert.equal(guardProbe, calculateInstructionGuard(37, [1, 17, 255, 1024], 12, 987654321, guardProbeTable),
  'guard must be deterministic for the same build tuple');
assert.notEqual(guardProbe, calculateInstructionGuard(38, [1, 17, 255, 1024], 12, 987654321, guardProbeTable),
  'guard must bind opcode identity');
assert.notEqual(guardProbe, calculateInstructionGuard(37, [1, 17, 255, 1024], 12, 987654322, guardProbeTable),
  'guard must bind the prototype seed');
const feistelProbeKeys = [1, 8, 4, 13, 7, 2, 15, 6, 3, 11, 5, 14, 9, 0, 12, 10];
const feistelProbe = Array.from({ length: 256 }, (_, value) => feistelDispatchByte(value, feistelProbeKeys));
assert.equal(new Set(feistelProbe).size, 256, 'Feistel dispatch must permute all 256 byte values');

const transportProbeBytes = Uint8Array.from([0, 1, 7, 15, 63, 127, 128, 191, 254, 255, 3, 88]);
const transportProbe = encodePayloadBase94(transportProbeBytes);
assert.equal(transportProbe.text.length, Math.ceil(transportProbeBytes.length / 4) * 5,
  'transport envelope must pack four bytes into exactly five printable characters');
assert.match(transportProbe.text, /^[!-~]+$/,
  'transport envelope must mix the whole printable 94-character alphabet, not one digit run');
assert.doesNotMatch(transportProbe.text, /^\d+$/,
  'transport envelope must not fall back to the retired decimal-digit format');
assert.equal(transportProbe.alphabet.length, 94,
  'transport alphabet must contain exactly 94 unique printable characters');
assert.equal(new Set(transportProbe.alphabet).size, 94,
  'transport alphabet characters must be unique per build');
const maskProbeBytes = Uint8Array.from([0, 1, 7, 15, 63, 127, 128, 191, 254, 255]);
const maskSalt = 71, maskStep = 37, maskMix = 119;
const maskRoundTrip = Uint8Array.from(maskProbeBytes, (byte, index) => {
  const position = (index % 65535) + 1;
  const masked = (byte + transportPositionMask(maskSalt, maskStep, maskMix, position)) % 256;
  return (masked - transportPositionMask(maskSalt, maskStep, maskMix, position) + 256) % 256;
});
assert.deepEqual(maskRoundTrip, maskProbeBytes,
  'position diffusion masking must round-trip every byte exactly');
const transportDecoded = decodePayloadBase94(
  transportProbe.text, transportProbe.seeds, transportProbe.alphabet,
  transportProbe.length, transportProbe.salt, transportProbe.step, transportProbe.mix
);
assert.deepEqual(Array.from(transportDecoded), Array.from(transportProbeBytes),
  'transport envelope must decode back to the exact input bytes');
assert.throws(() => decodePayloadBase94(
  String.fromCharCode(32) + transportProbe.text.slice(1), transportProbe.seeds, transportProbe.alphabet,
  transportProbe.length, transportProbe.salt, transportProbe.step, transportProbe.mix
), /alphabet/, 'a character outside the transport alphabet must fail closed');
assert.throws(() => decodePayloadBase94(
  transportProbe.text.slice(0, -1), transportProbe.seeds, transportProbe.alphabet,
  transportProbe.length, transportProbe.salt, transportProbe.step, transportProbe.mix
), /length mismatch/, 'a truncated transport text must fail closed');
process.stdout.write('PASS base94-transport | bytes=' + transportProbeBytes.length +
  ' chars=' + transportProbe.text.length + ' ratio=' +
  (transportProbe.text.length / transportProbeBytes.length).toFixed(2) + '\n');

function makePrototype(opcodes = ['HALT']) {
  const length = opcodes.length;
  return {
    parameterCount: 0,
    maxRegister: 32,
    registerOffset: 0,
    isVararg: false,
    upvalues: [],
    freshRegs: [],
    vmKind: 1,
    operandLayout: [1, 2, 3, 4],
    constants: [],
    functions: [],
    soa: {
      opcodes: opcodes.slice(),
      regA: Array(length).fill(0),
      regB: Array(length).fill(0),
      regC: Array(length).fill(0),
      regD: Array(length).fill(0)
    }
  };
}

const validIrProbe = makePrototype();
validIrProbe.functions.push(makePrototype());
assignOperandLayouts(validIrProbe);
assert.equal(validatePrototypeTree(validIrProbe), true, 'valid nested VM prototype graph should pass verification');
assert.deepEqual([...validIrProbe.operandLayout].sort(), [1, 2, 3, 4], 'operand layout must be a complete lane permutation');
assert.deepEqual([...validIrProbe.functions[0].operandLayout].sort(), [1, 2, 3, 4], 'child prototypes must receive independent lane permutations');
assert.ok(Number.isInteger(validIrProbe.opcodeSalt) && validIrProbe.opcodeSalt >= 1 && validIrProbe.opcodeSalt <= 65535,
  'each prototype must receive an independent bounded opcode salt');
assert.ok(Number.isInteger(validIrProbe.functions[0].opcodeSalt) && validIrProbe.functions[0].opcodeSalt >= 1 && validIrProbe.functions[0].opcodeSalt <= 65535,
  'nested prototypes must receive their own bounded opcode salt');

const unaryFusionProbe = makePrototype(['UNM', 'MOVE', 'HALT']);
unaryFusionProbe.soa.regA = [4, 9, 0];
unaryFusionProbe.soa.regB = [2, 4, 0];
assignOperandLayouts(unaryFusionProbe);
fuseSuperoperators(unaryFusionProbe);
assert.deepEqual(unaryFusionProbe.soa.opcodes, ['SUPER_UNARY_MOVE', 'HALT'],
  'safe unary-operation plus MOVE sequences must fuse into a dedicated VM instruction');
assert.equal(unaryFusionProbe.soa.regD[0], 9 * 8,
  'unary superoperator descriptor must preserve the original destination register');
assert.equal(validatePrototypeTree(unaryFusionProbe), true,
  'the VM verifier must accept a correctly packed unary superoperator');

const binaryFusionProbe = makePrototype(['ADD', 'MOVE', 'HALT']);
binaryFusionProbe.soa.regA = [4, 9, 0];
binaryFusionProbe.soa.regB = [2, 4, 0];
binaryFusionProbe.soa.regC = [3, 0, 0];
assignOperandLayouts(binaryFusionProbe);
fuseSuperoperators(binaryFusionProbe);
assert.deepEqual(binaryFusionProbe.soa.opcodes, ['SUPER_MOVE', 'HALT'],
  'binary-operation plus MOVE sequences must retain binary fusion support');
assert.equal(validatePrototypeTree(binaryFusionProbe), true,
  'the VM verifier must accept a correctly packed binary superoperator');

const invalidOpcodeProbe = makePrototype(['NOT_A_VM_OPCODE']);
assert.throws(() => validatePrototypeTree(invalidOpcodeProbe), /structural validation/, 'unknown opcodes must fail closed');
const invalidArrayProbe = makePrototype();
invalidArrayProbe.soa.regC = [];
assert.throws(() => validatePrototypeTree(invalidArrayProbe), /structural validation/, 'inconsistent SOA lengths must fail closed');
const invalidLayoutProbe = makePrototype();
invalidLayoutProbe.operandLayout = [1, 1, 2, 3];
assert.throws(() => validatePrototypeTree(invalidLayoutProbe), /structural validation/, 'duplicate operand lanes must fail closed');
const invalidRegisterProbe = makePrototype(['MOVE']);
invalidRegisterProbe.soa.regA[0] = 33;
assert.throws(() => validatePrototypeTree(invalidRegisterProbe), /structural validation/, 'out-of-range register references must fail closed');
const invalidJumpProbe = makePrototype(['JMP']);
invalidJumpProbe.soa.regA[0] = 3;
assert.throws(() => validatePrototypeTree(invalidJumpProbe), /structural validation/, 'out-of-range jump targets must fail closed');
const cyclicIrProbe = makePrototype();
cyclicIrProbe.functions.push(cyclicIrProbe);
assert.throws(() => validatePrototypeTree(cyclicIrProbe), /structural validation/, 'cyclic prototype graphs must fail closed');
const originalPool = [
  { type: 'Number', value: 7 },
  { type: 'String', value: 'global-read' },
  { type: 'String', value: 'global-write' }
];
const constantPoolProbe = makePrototype(['LOADK', 'GETGLOBAL', 'SETGLOBAL', 'MUT_LOADK', 'MOVE']);
constantPoolProbe.constants = originalPool.slice();
assignOperandLayouts(constantPoolProbe);
constantPoolProbe.soa.regA = [1, 2, 3, 4, 5];
constantPoolProbe.soa.regB = [1, 2, 3, 2, 1];
randomizeConstantPool(constantPoolProbe, () => 0);
assert.deepEqual(constantPoolProbe.constants, [originalPool[1], originalPool[2], originalPool[0]],
  'the constant pool must be permuted independently from source insertion order');
assert.deepEqual(constantPoolProbe.soa.regB, [3, 1, 2, 1, 1],
  'LOADK/global/MUT_LOADK references must be remapped while register operands stay unchanged');
assert.equal(validatePrototypeTree(constantPoolProbe), true,
  'the VM verifier must accept a consistently remapped constant pool');

const invalidConstantProbe = makePrototype(['LOADK']);
invalidConstantProbe.soa.regA[0] = 1;
invalidConstantProbe.soa.regB[0] = 1;
assert.throws(() => validatePrototypeTree(invalidConstantProbe), /structural validation/,
  'invalid constant indices must fail closed');
process.stdout.write('PASS constant-pool permutation | literal/global reference remapping\\n');

process.stdout.write('PASS VM IR verifier | opcode | SOA | registers | jumps | layouts | cycles\\n');

const fromHex = value => Uint8Array.from(value.match(/../g), pair => Number.parseInt(pair, 16));
const chachaVectorKey = fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
const chachaVectorNonce = fromHex('000000090000004a00000000');
const chachaVectorOutput = chacha20Xor(new Uint8Array(64), chachaVectorKey, chachaVectorNonce, 1);
assert.equal(
  Buffer.from(chachaVectorOutput).toString('hex'),
  '10f1e7e4d13b5915500fdd1fa32071c4c7d1f4c733c068030422aa9ac3d46c4ed2826446079faa0914c2d705d98b02a2b5129cd1de164eb9cbd083e8a2503c4e',
  'ChaCha20 must match the RFC 8439 block-function test vector'
);
const chachaRoundTripInput = new TextEncoder().encode('Thodev 1.2.0 authenticated numeric VM payload round trip 🌌');
assert.deepEqual(
  chacha20Xor(chacha20Xor(chachaRoundTripInput, chachaVectorKey, chachaVectorNonce), chachaVectorKey, chachaVectorNonce),
  chachaRoundTripInput,
  'ChaCha20 encryption and decryption must be symmetric'
);

const botSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const workerSource = await readFile(new URL('../obfuscate-worker.js', import.meta.url), 'utf8');
const obfuscatorSource = await readFile(new URL('../obfuscator.js', import.meta.url), 'utf8');
assert.ok(!obfuscatorSource.includes('local __opcodes={};'), 'VM must not predecode all opcodes into a plaintext array');
assert.ok(obfuscatorSource.includes('local storedGuard=p[13][i]') && obfuscatorSource.includes('p[6][i]=op'), 'startup prototype verification must validate and cache decoded opcodes');
assert.ok(obfuscatorSource.includes('const cacheBoxedRegisterMetadata = encryptedPacked.length <= 256 * 1024') && obfuscatorSource.includes('local __cache=__p[17]') && obfuscatorSource.includes('local __scanEnabled=1-(__p[18] or 0)') && obfuscatorSource.includes('__p[17]=__boxed'), 'VM boxed-register metadata must be cached for regular-size payloads without adding a Lua control-flow level');
assert.ok(obfuscatorSource.includes("'local __boxed={};for __i=1,__p[2] do if __p[15][__i] then __boxed[__i]=true end end;"), 'oversized payloads must retain the original 1.2 VM prologue');
assert.ok(obfuscatorSource.includes("line.startsWith('local __cache=__p[17];') || line.startsWith('local __boxed={};')"), 'runtime primitive checks must attach to either compatible VM prologue');
assert.ok(!obfuscatorSource.includes('local __storedGuard=__p[13][__pcIdx]') && !obfuscatorSource.includes('local __fg=' + '${flowGuardRuntimeExpression('), 'hot VM loop must not recalculate per-instruction FlowGuard');
assert.ok(obfuscatorSource.includes('function calculateInstructionGuard') && obfuscatorSource.includes('__instructionGuard(op,p[7][i],p[8][i],p[9][i],p[10][i],i,p[19])'), 'instruction guards must be nonlinear and keyed by prototype seed');
assert.ok(obfuscatorSource.includes('p[19]=__rv()') && obfuscatorSource.includes('add(p[19])'), 'prototype guard seeds must be serialized and integrity-bound');
assert.ok(obfuscatorSource.includes('add(keys.operandRollModulus)') && obfuscatorSource.includes('add(__mixMod)'), 'per-build operand rolling modulus must be integrity-bound in generator and runtime hashes');
assert.ok(obfuscatorSource.includes('function feistelDispatchByte') && obfuscatorSource.includes('__permuteDispatch(p[6][i])'), 'opcode dispatch must use a nonlinear Feistel permutation');
assert.ok(obfuscatorSource.includes('bootstrapNoiseCount') && obfuscatorSource.includes('bootstrapRemap'), 'bootstrap pool ordering and cardinality must vary per build');
assert.ok(obfuscatorSource.includes("__TAB.concat({' + fragments.join(',') + '})"), 'bootstrap literal fragments must use table.concat rather than a deeply right-associated string concatenation chain');
assert.ok(obfuscatorSource.includes('local __maskByte=function(ci,bi)'), 'constant decoder must use a nonlinear keyed byte mask');
assert.ok(obfuscatorSource.includes('function assignOperandLayouts(prototype)') && obfuscatorSource.includes('current.operandLayout = lanes'), 'each prototype must receive a randomized operand lane permutation before validation');
assert.ok(obfuscatorSource.includes('p[16][1]*17+p[16][2]*31+p[16][3]*47+p[16][4]*61'), 'opcode masking must bind to the current prototype operand layout');
assert.ok(obfuscatorSource.includes('local logical=p[16][lane+1]'), 'runtime parser must decode operands according to the serialized lane permutation');
assert.ok(obfuscatorSource.includes('for i=1,4 do add(p[16][i]) end'), 'runtime integrity hash must include the operand layout');
assert.ok(obfuscatorSource.includes('chacha20Xor(Uint8Array.from(packed), keys.payloadCipher.key, keys.payloadCipher.nonce, 1)'), 'serialized VM payload must receive the per-build ChaCha20 layer');
assert.ok(obfuscatorSource.includes('function createMaskedWordSchedule(words)'), 'the ChaCha key schedule must use independently masked and permuted word shares');
assert.ok(obfuscatorSource.includes("Array.from('!#$%&()*+,-./:;<=>?@[]^_{}~')"), 'the symbol packet must choose each 16-character alphabet from a wider punctuation pool');
assert.ok(obfuscatorSource.includes('local __bxor=__bitlib and __bitlib.bxor') && obfuscatorSource.includes('local __bandf=__bitlib and __bitlib.band') && obfuscatorSource.includes('local __borf=__bitlib and __bitlib.bor'), 'VM bit operations must be captured once during bootstrap rather than looked up in the hot path');
assert.ok(obfuscatorSource.includes('local __lshift=__bitlib and __bitlib.lshift;local __rshift=__bitlib and __bitlib.rshift') && obfuscatorSource.includes('if left and __lshift then return __u32(__lshift(v,n))'), 'shift functions must be cached while preserving the fallback path');

assert.ok(obfuscatorSource.includes('local __CCKM={') && obfuscatorSource.includes('local __CCKX={') && obfuscatorSource.includes('local __CCKO={') && obfuscatorSource.includes('__CCK[__CCKO[i]]=__CCXOR(__CCKM[i],__CCKX[i])'), 'runtime must reconstruct ChaCha keys from shuffled XOR shares rather than store the raw key words');
assert.ok(obfuscatorSource.includes('local __CCSaveKey,__CCSaveNonce=__CCK,__CCN') && obfuscatorSource.includes('Cipher primitive integrity failed'), 'runtime must pass a ChaCha20 RFC 8439 known-answer self-test before decrypting');
assert.ok(!obfuscatorSource.includes("'local __CCK={' + chachaKeyWords.map(chachaLuaNumber).join(',') + '}'"), 'raw ChaCha key words must not be emitted as one ordered array');
assert.ok(!obfuscatorSource.includes("'local __CCN={' + chachaNonceWords.map(chachaLuaNumber).join(',') + '}'"), 'raw ChaCha nonce words must not be emitted as one ordered array');
assert.ok(obfuscatorSource.includes('__raw=__CCX(__raw)'), 'Lua runtime must decrypt ChaCha20 before parsing VM prototypes');
assert.ok(obfuscatorSource.includes('calculatePayloadChecksum(encryptedPacked, keys)'), 'payload checksum must cover the ChaCha20 ciphertext before runtime decryption');
assert.ok(obfuscatorSource.includes('encodePayloadBase94(encryptedPacked)'), 'runtime payload must use the 1.0.1 printable-94 ARX transport envelope');
assert.ok(!obfuscatorSource.includes('encodeNumericPayload'), 'the retired decimal-token envelope must be fully removed from the runtime core');
assert.ok(!obfuscatorSource.includes('__acc=__acc..__char(value)') &&
  !obfuscatorSource.includes('__acc=__acc..__C(value)'),
  'large payload decoders must not concatenate one byte at a time');
assert.ok(obfuscatorSource.includes('local __regionXor=function(a,b)return __u32(__XOR(a,b))end') &&
  !obfuscatorSource.includes('__regionXorLut') &&
  !obfuscatorSource.includes('__rXL'),
  'HMAC must reuse the bootstrap XOR helper instead of allocating a second 65,536-entry XOR lookup table');
assert.ok(obfuscatorSource.includes('__chunkCount>=1024') &&
  obfuscatorSource.includes('__TAB.concat(__chunk)') &&
  obfuscatorSource.includes('__TABLE.concat(__chunk)') &&
  obfuscatorSource.includes('__XOR=__BOOT[22]') &&
  obfuscatorSource.includes('__XORBYTE') &&
  obfuscatorSource.includes('__BXOR=__BITLIB'),
  'both payload decoders must use bounded chunk concatenation');
assert.ok(obfuscatorSource.includes('local __CT=__BDEC(__PAYL,'), 'the runtime must decode the transport envelope through the proven bootstrap ARX decoder');
assert.ok(obfuscatorSource.includes("it[1]=4;it[2]=v"), 'VM string constants must be decoded once and memoized in the constant slot');
assert.ok(obfuscatorSource.includes('const constantPoolSlot = randomInteger(21, 31)') &&
  obfuscatorSource.includes("replaceAll('p[11]'") &&
  obfuscatorSource.includes('local __entry={__VM,__PROGRAM};return __entry[1](__entry[2],{}, {}, ...)'),
  'each build must randomize the constant-pool field and avoid the fixed return-call capture signature');
assert.ok(obfuscatorSource.includes('local __OPS6,__OPS7,__OPS8,__OPS9,__OPS10=__p[6],__p[7],__p[8],__p[9],__p[10]'), 'the VM hot loop must cache its five per-instruction operand arrays in locals');
assert.ok(obfuscatorSource.includes('local function __instructionGuard(op,a,b,c,d,pos,seed)') && obfuscatorSource.includes('local guard=__instructionGuard(op,p[7][i],p[8][i],p[9][i],p[10][i],i,p[19])'), 'startup verifier must use a scoped nonlinear guard outside the VM hot loop');
assert.ok(obfuscatorSource.includes('__regionEnsureByteLuts'), 'region authentication must fall back to a lazily built byte-pair LUT instead of per-call nibble decomposition');
assert.ok(obfuscatorSource.includes('encodeDispatchOpcode') && obfuscatorSource.includes('dispatchRoundKeys') && obfuscatorSource.includes('feistelDispatchByte') && obfuscatorSource.includes('__permuteDispatch(p[6][i])'), 'VM bytecode must be remapped once through a randomized Feistel permutation before dispatch');
assert.ok(obfuscatorSource.includes('replaceRuntimeTypeLiterals') && obfuscatorSource.includes('luaFragmentedStringExpression'), 'runtime type checks must not expose whole type-name string literals');
assert.ok(obfuscatorSource.includes('luaMaskedByteString(sealVectorBytes, sealRuntimeSlots)') && obfuscatorSource.includes('local function __sealDecodeBytes') && obfuscatorSource.includes('randomInteger(160, 255)'), 'prefix seal must use a per-build hex-indexed primitive pool with Lua 5.1-compatible decoding');
assert.ok(!obfuscatorSource.includes('__sealStringChar'), 'stable seal char symbol must not remain in the runtime generator');
assert.ok(obfuscatorSource.includes('luaByteStringLiteral(Uint8Array.from(runtimeAlphabetEncoded))'), 'runtime alphabet metadata must not expose a numeric byte array');
assert.ok(obfuscatorSource.includes('flattenControlFlow(prototype, 1, 16000)'), 'control-flow flattening must use a bounded per-prototype instruction budget');
assert.ok(obfuscatorSource.includes('injectJunkCode(prototype);') && obfuscatorSource.includes('n > 50000 ? 0.0002'), 'junk instructions must remain bounded to a very small budget');
assert.ok(obfuscatorSource.includes("V['STACK_'+name] = V[name]") && obfuscatorSource.includes('V.STACK_GETTABLE = V.GETTABLE') && obfuscatorSource.includes('V.STACK_SETTABLE = V.SETTABLE'), 'stack VM variants must use direct handlers without per-op stack allocations');
assert.ok(obfuscatorSource.includes('buildSuperoperatorTree') && !obfuscatorSource.includes('__stack[__sp]=__get(__r,__b)'), 'SUPER_MOVE must avoid temporary stack-table operations');
assert.ok(!obfuscatorSource.includes("' else if __sop<'") && !obfuscatorSource.includes('then ${entry.body} else if __op<'), 'dispatch trees must use elseif rather than double-nested else-if blocks to stay under Lua 5.1 parser depth limits');
assert.equal((botSource.match(/\.setName\('obfuscate'\)/g) || []).length, 1, 'there must be exactly one /obfuscate command');
assert.ok(!botSource.includes('obfuscate-simple'), 'the retired /obfuscate-simple command must not be registered or routed');
assert.ok(!workerSource.includes('simple-obfuscator') && !workerSource.includes('workerData.mode'), 'worker must expose only the full VM path');
assert.equal(existsSync(new URL('../simple-obfuscator.js', import.meta.url)), false, 'the retired simple obfuscator module must be deleted');
assert.ok(!obfuscatorSource.includes('options.profile'), 'the compiler must not expose a lightweight profile');
assert.ok(botSource.includes('const OBFUSCATE_CREDIT_COST = 2'), 'the only obfuscation command must retain its two-credit cost');
assert.ok(botSource.includes("setLabel('Stop Obfuscate')"), 'active progress messages must expose the stop button');
assert.ok(botSource.includes('ButtonStyle.Danger'), 'the stop button must be red');
assert.ok(botSource.includes("'Stop Process Obfuscate'"), 'stopped jobs must use the requested embed title');
assert.ok(botSource.includes("'• You stopped obfuscate in ' + stoppedAt + '%'"), 'stopped jobs must show the last progress percentage as a bullet');
assert.ok(botSource.includes('worker.terminate()'), 'the stop action must terminate the worker');
assert.ok(botSource.includes('createStopButtonRow(interaction.id)'), 'the stop button must remain on progress updates');
assert.ok(!botSource.includes('.addSubcommand('), 'the /obfuscate command must not use subcommands');
assert.ok(!botSource.includes(".setName('mode')"), 'the /obfuscate command must not expose a mode field');
assert.ok(botSource.includes(".setName('option')"), 'the command must expose one choice field');
assert.equal((botSource.match(/\{ name: 'Upload File \(Recommend\)', value: 'file' \}/g) || []).length, 1, 'the full VM command must recommend file uploads');
assert.ok(botSource.includes("{ name: 'Input Code', value: 'input' }"), 'Input Code choice missing');
assert.ok(botSource.includes('interaction.showModal(createInputModal())'), 'Input Code must open the single full-VM modal');
assert.ok(botSource.includes('TDEV_MEMORY_GUARD_MB'), 'bot must guard total RSS before hosting memory exhaustion');
assert.equal(parseMemoryGuardMb(undefined), 440, 'memory guard must default to 440 MB');
assert.equal(parseMemoryGuardMb('0'), 0, 'zero must disable the RSS memory guard');
assert.equal(parseMemoryGuardMb('150'), 150, 'memory guard must accept explicit limits');
assert.equal(parseMemoryGuardMb('5000'), 4096, 'memory guard must clamp unsafe large values');
assert.equal(parseMemoryGuardMb('-5'), 0, 'negative memory guard values must clamp to zero');
assert.equal(parseMemoryGuardMb('invalid'), 440, 'invalid memory guard values must use the default');
assert.ok(!obfuscatorSource.includes('__regionHasNativeBits'), 'region authentication must not downgrade when native bit operations are missing');
assert.ok(!obfuscatorSource.includes('__verifyFastPayloadRegions'), 'legacy runtimes must use the HMAC-SHA256 region verifier');
assert.ok(obfuscatorSource.includes('AsyncLocalStorage'), 'concurrent builds must isolate their per-build cipher constants');
assert.ok(obfuscatorSource.includes('validatePrototypeTree(prototype)'), 'the compiler must validate its final VM graph before serialization');
assert.ok(botSource.includes('GatewayIntentBits.MessageContent'), 'the +obfvf text command must be enabled with Message Content intent');
assert.ok(botSource.includes("message.content.trim().toLowerCase() !== TOS_COMMAND"), 'the +obfvf command must be handled from guild messages');
assert.ok(botSource.includes('hasAcceptedTerms(message.author.id)'), 'already verified +obfvf users must be recognized');
assert.ok(botSource.includes("content: 'You have already verified.'"), 'already verified users must receive the requested reply');
assert.ok(botSource.includes('requireAcceptedTerms(interaction)'), 'slash commands and modal submissions must require accepted ToS');
assert.ok(botSource.includes('createRandomOutputFilename()'), 'each output attachment must use a generated filename');
assert.ok(botSource.includes('The file is quite large, please wait a moment...'), 'large files must show the requested progress embed');
assert.ok(botSource.includes('The process will be improved in the near future.'), 'large-file completion embed text is missing');
assert.ok(botSource.includes('TDEV_MAX_QUEUED_JOBS'), 'the processing queue must be configurable');
assert.ok(botSource.includes("setCustomId(TOS_BUTTON_PREFIX + ':accept:' + userId)"), 'Accept must be bound to the ToS requester');
assert.ok(botSource.includes("setCustomId(TOS_BUTTON_PREFIX + ':decline:' + userId)"), 'Decline must be bound to the ToS requester');
assert.ok(botSource.includes("TOS_DECLINE_COLOR = 0xD94B4B"), 'Decline embed must use a red color');
assert.ok(botSource.includes("TOS_ACCEPT_COLOR = 0x2EAD66"), 'Accept embed must use a green color');
assert.ok(botSource.includes("ERROR_COLOR = 0x393A41"), 'error embeds must use the requested gray color');
assert.ok(botSource.includes('LARGE_FILE_EMBED_THRESHOLD = 1024 * 1024'), 'large-file embed threshold must be one MiB');
assert.ok(botSource.includes('revokeTermsAcceptance(interaction.user.id)'), 'Decline must revoke an earlier acceptance');
assert.equal(classifyJobSize(LIGHT_JOB_LIMIT_BYTES), 'light');
assert.equal(classifyJobSize(LIGHT_JOB_LIMIT_BYTES + 1), 'medium');
assert.equal(classifyJobSize(MEDIUM_JOB_LIMIT_BYTES + 1), 'large');
assert.equal(canStartJob('light', 1, 0, 2), true, 'a second light job should run alongside a light job');
assert.equal(canStartJob('medium', 1, 0, 2), false, 'medium jobs must wait for light jobs to finish');
assert.equal(canStartJob('light', 2, 0, 2), false, 'light concurrency must respect its cap');
assert.equal(canStartJob('large', 0, 1, 2), false, 'large jobs must run exclusively');
assert.deepEqual(workerResourceLimitsFor(1000), { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16, stackSizeMb: 8 });
assert.deepEqual(workerResourceLimitsFor(500000), { maxOldGenerationSizeMb: 160, maxYoungGenerationSizeMb: 24, stackSizeMb: 8 });
assert.deepEqual(workerResourceLimitsFor(2000000), { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 8 });
for (let i = 0; i < 10; i++) {
  assert.match(createRandomOutputFilename(), /^\d{20}\.txt$/, 'output filenames must contain exactly 20 digits');
}

assert.ok(!botSource.includes('AbortSignal.any('), 'download cancellation must not depend on AbortSignal.any');
assert.ok(botSource.includes('createDownloadRequestSignal(signal, 60000)'), 'attachment downloads must use the compatible linked timeout signal');
assert.ok(botSource.includes('result.outputBytes instanceof Uint8Array'), 'bot must receive transferred output bytes');
assert.ok(botSource.includes("status: 'idle'"), 'bot presence must use Discord idle status');
assert.ok(botSource.includes("Wait Process...\\n[' + bar + '] ' + normalized + '%';"), 'progress must show the Wait Process label, ten-cell bar and percentage');
assert.ok(botSource.includes('Math.max(0, Math.min(100, Math.round(Number(percent) || 0)))'), 'progress percentage must be clamped to 0-100');
assert.ok((botSource.split('allowedMentions: { parse: [] }').length - 1) >= 3, 'all user-derived error replies must disable mention parsing');
assert.ok(!botSource.includes("status: 'online'"), 'bot presence must not use online status');
assert.ok(botSource.includes("interaction.options.getString('option', true)"), 'choice must be required');
assert.ok(botSource.includes("rawSource.length > INPUT_CODE_MAX_LENGTH"), 'modal must allow exactly 4,000 characters and reject longer input');
assert.ok(botSource.includes("normalizeInputCode(rawSource)"), 'modal source must be normalized before parsing');
assert.ok(botSource.includes("use Upload File for the full source."), 'modal must explain the full-file path for long scripts');
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);
const BOM = String.fromCharCode(0xfeff);
assert.equal(normalizeInputCode(BOM + 'local a = 1' + CR + LF + 'print(a)'), 'local a = 1' + LF + 'print(a)', 'BOM and CRLF should be normalized');
assert.equal(formatOutputSize(950), '950 B', 'small output sizes must stay in bytes');
assert.equal(formatOutputSize(1024), '1.02 KB', 'kilobyte display must use decimal units');
assert.equal(formatOutputSize(1005650), '1.01 MB', 'a file over one million bytes must display in MB');
assert.equal(formatOutputSize(1650000), '1.65 MB', 'megabyte display must preserve decimal MB values');
assert.equal(normalizeInputCode('local a = 1' + CR + 'print(a)'), 'local a = 1' + LF + 'print(a)', 'lone CR should be normalized');
const fence = String.fromCharCode(96).repeat(3);
assert.equal(normalizeInputCode(fence + 'lua' + CR + LF + 'print("ok")' + CR + LF + fence), 'print("ok")', 'outer Markdown code fences should be removed');


const regionProbePayload = 'R'.repeat(150000);
const watermarkIdProbe = Uint8Array.from({ length: 16 }, (_, index) => (index * 29 + 7) % 256);
const regionProbeKeys = {
  watermarkId: watermarkIdProbe,
  bytecodeKey: 23, operandKey: 31, payloadFirstKey: 47, payloadSecondKey: 53,
  firstKey: 11, secondKey: 17, flowKeyA: 59, flowKeyB: 61,
  integrity: {
    hashModulus: 2147483629, payloadModulusA: 2147483587, payloadModulusB: 2147483563,
    payloadMultiplierA: 65599, payloadMultiplierB: 131071, payloadPositionModulus: 65521
  }
};
const regionProbe = createPayloadRegionAuthentication(regionProbePayload, regionProbeKeys);
assert.ok(regionProbe.regionSize >= 98304 && regionProbe.regionSize <= 131072 && regionProbe.regionSize % 16384 === 0,
  'region authentication must randomize between 96 and 128 KiB to bound Lua 5.1 startup work');
assert.equal(regionProbe.tags.length, Math.ceil(regionProbePayload.length / regionProbe.regionSize),
  'region authentication must create a tag for every payload region');
assert.equal(regionProbe.key.length, 32, 'region authentication key must be 256 bits');
assert.equal(regionProbe.buildId.length, 16, 'region authentication build ID must be 128 bits');
assert.deepEqual(regionProbe.buildId, Array.from(watermarkIdProbe),
  'the forensic build watermark must be bound to the same authenticated payload build ID');
assert.ok(regionProbe.domain.length > Buffer.byteLength('TDEV_REGION_AUTH_V1\0', 'ascii'),
  'region authentication domain must include per-build random bytes');
const regionDomain = Buffer.from(regionProbe.domain);

for (let index = 0; index < regionProbe.tags.length; index++) {
  const chunk = Buffer.from(regionProbePayload.slice(index * regionProbe.regionSize, (index + 1) * regionProbe.regionSize), 'ascii');
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32BE(index + 1, 0);
  header.writeUInt32BE(chunk.length, 4);
  const expected = createHmac('sha256', Buffer.from(regionProbe.key))
    .update(regionDomain).update(Buffer.from(regionProbe.buildId)).update(header).update(chunk).digest();
  assert.ok(timingSafeEqual(expected, Buffer.from(regionProbe.tags[index])),
    'region authentication tag must bind the region bytes, order, length and per-build domain');
}

const modifiedRegion = Buffer.from(regionProbePayload, 'ascii');
modifiedRegion[regionProbe.regionSize + 3] ^= 1;
const modifiedChunk = modifiedRegion.subarray(regionProbe.regionSize, Math.min(regionProbe.regionSize * 2, modifiedRegion.length));
const modifiedHeader = Buffer.allocUnsafe(8);
modifiedHeader.writeUInt32BE(2, 0);
modifiedHeader.writeUInt32BE(modifiedChunk.length, 4);
const modifiedTag = createHmac('sha256', Buffer.from(regionProbe.key))
  .update(regionDomain).update(Buffer.from(regionProbe.buildId)).update(modifiedHeader).update(modifiedChunk).digest();
assert.ok(!timingSafeEqual(modifiedTag, Buffer.from(regionProbe.tags[1])),
  'changing a byte in a region must invalidate its HMAC authentication tag');
process.stdout.write('PASS payload-region-hmac | randomized regions | tamper-detected\n');

const cases = [
  {
    name: 'long-bracket-level-markers',
    source: 'local text = [==[long string containing ]] and ]=] safely]==]; print(text)',
    expected: 'long string containing ]] and ]=] safely',
    language: 'auto'
  },
  {
    name: 'string-and-table-call-sugar',
    source: 'local function echo(value) return value end; local text = echo "sugar"; local values = echo { 1, 2, 3 }; print(text, values[2])',
    expected: 'sugar\t2',
    language: 'auto'
  },
  {
    name: 'chained-string-methods',
    source: 'local result = ("hello"):upper():sub(1, 3); print(result)',
    expected: 'HEL',
    language: 'auto'
  },
  {
    name: 'metatable-arithmetic',
    source: 'local mt = { __add = function(a, b) return a.value + b.value end }; local left = setmetatable({ value = 19 }, mt); local right = setmetatable({ value = 23 }, mt); print(left + right)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'luau-type-alias-and-function-annotations',
    source: 'type Point = { x: number, y: number }; local function total(point: Point): number return point.x + point.y end; local point: Point = { x = 19, y = 23 }; print(total(point))',
    expected: '42',
    language: 'luau'
  },
  {
    name: 'luau-const-attributes-and-type-functions',
    source: 'const function double<T>(value: T): T\n  return value + value\nend\ntype function Identity<T>(value: type<T>)\n  return value\nend\nexport type function ExportedIdentity<T>(value: type<T>)\n  return value\nend\ntype NumberAlias = Identity<number>\nconst base: NumberAlias = 21\n@native function nativeFunction(value: number): number\n  return value + 1\nend\nlocal mapped = @[native, deprecated("superseded")] function(value: number): number\n  return value * 2\nend\nprint(double(base), mapped(21), nativeFunction(41))',
    expected: '42\t42\t42',
    language: 'auto'
  },
  {
    name: 'luau-interpolation',
    source: 'local name = "world"; print(`Hello, {name}! Sum: {1 + 2}`)',
    expected: 'Hello, world! Sum: 3',
    language: 'luau'
  },
  {
    name: 'luau-continue-compound-and-if-expression',
    source: 'local total = 0; for i = 1, 5 do if i % 2 == 0 then continue end; total += i end; local label = if total > 0 then "pos" else "nonpos"; print(label, total)',
    expected: 'pos\t9',
    language: 'luau'
  },
  {
    name: 'luau-generalized-table-iteration',
    source: 'local values = { 10, 20, 12 }; local total = 0; for _, value in values do total += value end; print(total)',
    expected: '42',
    language: 'luau'
  },
  {
    name: 'lua55-named-varargs',
    source: 'local function namedVarargFn(a, b, ...rest) local total = a + b; for _, value in ipairs(rest) do total = total + value end; return total end; print(namedVarargFn(1, 2, 3, 4, 5))',
    expected: '15',
    language: 'lua55'
  },
  {
    name: 'lua55-named-varargs-count-and-capture',
    source: 'local function make(...rest) return function() return rest.n, rest[1], rest[2] end end; local read = make(7, 8); print(read())',
    expected: '2\t7\t8',
    language: 'lua55'
  },
  {
    name: 'lua55-named-varargs-empty',
    source: 'local function count(...rest) return rest.n end; print(count())',
    expected: '0',
    language: 'lua55'
  },
  {
    name: 'lua55-named-varargs-table-mutable',
    source: 'local function change(...rest) rest[1] = 42; return rest[1], rest.n end; print(change(7, 8))',
    expected: '42\t2',
    language: 'lua55'
  },
  {
    name: 'luajit-ffi-long-string-call',
    source: 'local ffi = { cdef = function(value) return value end, typeof = function(value) return value end }; ffi.cdef[[typedef struct { int x; } Point;]]; local pointType = ffi.typeof("Point"); print(pointType)',
    expected: 'Point',
    language: 'luajit'
  },
  {
    name: 'plain-lua',
    source: 'print("hello")',
    expected: 'hello',
    language: 'auto'
  },
  {
    name: 'symbols-and-strings',
    source: 'local value = "@#$%^&*()-_=+[]{}|;:,.<>/?~"; print(value)',
    expected: '@#$%^&*()-_=+[]{}|;:,.<>/?~',
    language: 'auto'
  },
  {
    name: 'luau-type-annotation',
    source: '--!strict\nlocal answer: number = 42\nprint(answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'table-and-arithmetic',
    source: 'local values = { left = 19, right = 23 }; print(values.left + values.right)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'lua53-bitwise-and-floor-division',
    source: 'local value = (29 // 5) + (7 & 3); print(value)',
    expected: '8',
    language: 'auto'
  },
  {
    name: 'lua53-floor-division-by-zero-error',
    source: 'local ok = pcall(function() return 1 // 0 end); print(ok)',
    expected: 'false',
    language: 'lua53',
    onlyRuntime: 'lua5.3'
  },
  {
    name: 'lua53-modulo-by-zero-error',
    source: 'local ok = pcall(function() return 1 % 0 end); print(ok)',
    expected: 'false',
    language: 'lua53',
    onlyRuntime: 'lua5.3'
  },
  {
    name: 'lua53-floating-division-by-zero',
    source: 'local ok, value = pcall(function() return 1 / 0 end); print(ok, value == math.huge)',
    expected: 'true\ttrue',
    language: 'lua53',
    onlyRuntime: 'lua5.3'
  },
  {
    name: 'lua54-const-local',
    source: 'local answer<const> = 42; print(answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'luajit-basic',
    source: 'local value = 19 + 23; print(value)',
    expected: '42',
    language: 'luajit'
  },
  {
    name: 'lua55-basic',
    source: 'local value = 19 + 23; print(value)',
    expected: '42',
    language: 'lua55'
  },
  {
    name: 'roblox-getservice-style',
    source: '--!strict\nlocal game = {}\nfunction game:GetService(name: string)\n  return { Name = name }\nend\nlocal service = game:GetService("Players")\nprint(service.Name)',
    expected: 'Players',
    language: 'luau'
  },
  {
    name: 'captured-nil-and-false-registers',
    source: 'local function build() local missing; local flag = false; return function(value) if missing == nil and flag == false then missing = value; flag = true end; return missing, flag end end; local run = build(); print(run("first")); print(run("second"))',
    expected: 'first\ttrue\nfirst\ttrue',
    language: 'auto'
  },
  {
    name: 'deep-nested-upvalue-boxes',
    source: 'local function outer() local total = 4; return function() return function(delta) total = total + delta; return total end end end; local update = outer()(); print(update(2), update(3))',
    expected: '6\t9',
    language: 'auto'
  },
  {
    name: 'nested-closure-upvalue',
    source: 'local function build(base) local total = base; return function(delta) total = total + delta; return total end end; local add = build(19); print(add(23))',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'numeric-for-loop',
    source: 'local sum = 0; for i = 1, 5 do sum = sum + i end; print(sum)',
    expected: '15',
    language: 'auto'
  },
  {
    name: 'vararg-and-multiple-results',
    source: 'local function values(...) local a,b,c = ...; return a,b,c end; local a,b,c = values("alpha", 7, true); print(a,b,c)',
    expected: 'alpha\t7\ttrue',
    language: 'auto'
  },
  {
    name: 'unicode-string',
    source: 'print("Xin chào 🌌")',
    expected: 'Xin chào 🌌',
    language: 'auto'
  },
  {
    name: 'nested-table-access',
    source: 'local data = { nested = { answer = 42 } }; print(data.nested.answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'literal-secrecy-sentinel',
    source: 'local protectedValue = "THODEV_STATIC_SCAN_SENTINEL_7F3B9A"; print(protectedValue)',
    expected: 'THODEV_STATIC_SCAN_SENTINEL_7F3B9A',
    language: 'auto'
  },
  {
    name: 'bytewise-unicode-string-order',
    source: 'print("" < "𐀀", "" > "𐀀")',
    language: 'auto',
    differential: true
  },
  {
    name: 'numeric-concat-runtime-format',
    source: 'print(1.0 .. "", 1.5 .. "", 1e20 .. "")',
    language: 'auto',
    differential: true
  },
  {
    name: 'float-constant-folding-keeps-runtime-kind',
    source: 'print((1.0 + 2.0) .. "", (1 / 2) .. "", (-1.0) .. "")',
    language: 'auto',
    differential: true
  },
  {
    name: 'hex-integer-folding-keeps-integer-kind',
    source: 'print((0xDEAD + 1) .. "")',
    language: 'auto',
    differential: true
  },
  {
    name: 'hex-float-serialization-keeps-float-kind',
    source: 'print(0x1p3 .. "")',
    language: 'lua53',
    differential: true,
    onlyRuntime: 'lua5.3'
  },
  {
    name: 'lua53-wide-integer-literals',
    source: 'local left = 9007199254740993; local right = 9007199254740992; print(left == right, left - right)',
    language: 'lua53',
    differential: true
  },
  {
    name: 'closure-per-iteration-capture',
    source: 'local callbacks = {}; for i = 1, 3 do local value = i; callbacks[i] = function() return value end end; print(callbacks[1](), callbacks[2](), callbacks[3]())',
    language: 'auto',
    differential: true
  },
  {
    name: 'metatable-index-side-effects',
    source: 'local log = {}; local object = setmetatable({}, { __index = function(_, key) log[#log + 1] = "get:" .. key; return 40 end, __newindex = function(t, key, value) log[#log + 1] = "set:" .. key; rawset(t, key, value) end }); object.answer = 42; local value = object.missing; print(value, table.concat(log, ","))',
    language: 'auto',
    differential: true
  },
  {
    name: 'coroutine-yield-multiple-values',
    source: 'local co = coroutine.create(function(seed) local sent = coroutine.yield(seed + 1, nil, seed + 3); return sent * 2 end); local ok, first, middle, last = coroutine.resume(co, 10); local done, final = coroutine.resume(co, 21); print(ok, first, middle == nil, last, done, final)',
    language: 'auto',
    differential: true
  },
  {
    name: 'coroutine-wrap-yield-resume-and-final-return',
    source: 'local wrapped = coroutine.wrap(function(seed) local resumed = coroutine.yield(seed + 1, nil, seed + 3); coroutine.yield(resumed * 2, "middle"); return resumed * 3, "complete" end); local first, empty, third = wrapped(10); local second, label = wrapped(7); local final, state = wrapped(); print(first, empty == nil, third, second, label, final, state)',
    language: 'auto',
    differential: true
  },
  {
    name: 'coroutine-wrap-call-after-completion',
    source: 'local wrapped = coroutine.wrap(function(seed) local resumed = coroutine.yield("ready", nil, 3); return resumed, "complete" end); local first, middle, last = wrapped(7); local value, state = wrapped(21); local ok, message = pcall(wrapped); print(first, middle == nil, last, value, state, ok, type(message))',
    language: 'auto',
    differential: true
  },
  {
    name: 'multi-assignment-evaluates-extra-values',
    source: 'local calls = 0; local function nextValue(value) calls = calls + 1; return value end; local a, b = nextValue(1), nextValue(2), nextValue(3); print(a, b, calls)',
    language: 'auto',
    differential: true
  },
  {
    name: 'dispatch-heavy-arithmetic-loop',
    source: 'local total = 0; for i = 1, 2500 do local value = (i * 7 + 13) % 23; if value < 8 then total = total + value * 3 - 1 else total = total + value / 2 end end; print(total)',
    language: 'auto',
    differential: true
  },
];


function countDecimalEscapesInLuaStrings(source) {
  let quote = null;
  let count = 0;
  for (let i = 0; i < source.length; i++) {
    const character = source[i];
    if (!quote) {
      if (character === "'" || character === '"') quote = character;
      continue;
    }
    if (character === quote) {
      quote = null;
      continue;
    }
    if (character !== String.fromCharCode(92)) continue;
    const next = source[i + 1] || '';
    if (next === String.fromCharCode(92) || next === quote) {
      i++;
      continue;
    }
    if (/^[0-9]$/.test(next)) {
      count++;
      let digits = 0;
      while (digits < 3 && /^[0-9]$/.test(source[i + 1] || '')) {
        i++;
        digits++;
      }
      continue;
    }
    i++;
  }
  return count;
}

function stripLuaStringLiterals(source) {
  const code = [];
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const character = source[i];
    if (quote) {
      if (character === String.fromCharCode(92)) {
        i++;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      code.push(' ');
      continue;
    }
    if (character === '[') {
      const opening = source.slice(i).match(/^\[(=*)\[/);
      if (opening) {
        const closing = ']' + opening[1] + ']';
        const closingIndex = source.indexOf(closing, i + opening[0].length);
        if (closingIndex === -1) break;
        i = closingIndex + closing.length - 1;
        code.push(' ');
        continue;
      }
    }
    code.push(character);
  }
  return code.join('');
}

function mutateLongestLuaStringLiteral(source) {
  let best = null;
  for (let i = 0; i < source.length; i++) {
    const quote = source[i];
    if (quote !== "'" && quote !== '"') continue;
    const positions = [];
    let j = i + 1;
    while (j < source.length) {
      const character = source[j];
      if (character === String.fromCharCode(92)) {
        const next = source[j + 1] || '';
        if (/^[0-9]$/.test(next)) {
          let digits = 0;
          while (digits < 3 && /^[0-9]$/.test(source[j + 1] || '')) {
            j++;
            digits++;
          }
          j++;
        } else {
          j += 2;
        }
        continue;
      }
      if (character === quote) break;
      if (/^[A-Za-z0-9]$/.test(character)) positions.push(j);
      j++;
    }
    if (j < source.length && positions.length > 32 &&
        (!best || positions.length > best.positions.length)) {
      best = { positions };
    }
    i = j;
  }
  if (!best) throw new Error('No sufficiently large encoded string literal was found for the tamper test.');
  const position = best.positions[Math.floor(best.positions.length / 2)];
  const replacement = source[position] === 'A' ? 'B' : 'A';
  return source.slice(0, position) + replacement + source.slice(position + 1);
}

function makeTamperRegressionSource() {
  const statements = ['local total = 0'];
  let expected = 0;
  for (let i = 1; i <= 80; i++) {
    const value = 'THODEV_TAMPER_SENTINEL_' + String(i).padStart(3, '0');
    statements.push('local item' + i + ' = ' + JSON.stringify(value));
    statements.push('total = total + #item' + i);
    expected += value.length;
  }
  statements.push('print(total)');
  return { source: statements.join('\n'), expected: String(expected) };
}

async function assertHookedPrimitiveRejected(luaBin, temporaryDirectory, output, name, overrides) {
  const hookPath = join(temporaryDirectory, 'hook-' + name + '.lua');
  const hookSource = [
    'local __base = getfenv(0)',
    'local __env = { _G = {} }',
    ...overrides,
    'setmetatable(__env, { __index = __base })',
    'local __ran = false',
    '__env.print = function() __ran = true end',
    'local __run = function(...)',
    output,
    'end',
    'setfenv(__run, __env)',
    'local __ok = pcall(__run)',
    'if __ran then error("Hooked primitive was not rejected: ' + name + '") end'
  ].join('\n');
  await writeFile(hookPath, hookSource, 'utf8');
  execFileSync(luaBin, [hookPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  process.stdout.write('PASS ' + luaBin + ' primitive-hook-integrity-' + name + '\n');
}
async function assertLoadHooksDoNotReceiveSource(luaBin, temporaryDirectory) {
  const secret = 'THODEV_LOAD_HOOK_SECRET_1A7C';
  const source = 'local secret = "' + secret + '"; print(#secret)';
  const output = await obfuscateLua(source, { language: 'auto', runtimeProtection: true });
  assert.ok(!output.includes(secret), 'loader-hook probe source must not appear in generated output');

  const outputPath = join(temporaryDirectory, 'loader-hook-probe-obfuscated.lua');
  const runnerPath = join(temporaryDirectory, 'loader-hook-probe-runner.lua');
  await writeFile(outputPath, output, 'utf8');
  const isLuau = luaBin.endsWith('/luau') || luaBin.toLowerCase() === 'luau.exe';
  const runner = [
    'local __base = _G',
    'local __seen = {}',
    'local __env = {}',
    'setmetatable(__env, { __index = __base })',
    '__env._G = __env',
    'local function __wrapLoader(__fn)',
    '  if type(__fn) ~= "function" then return nil end',
    '  return function(__source, ...)',
    '    if type(__source) == "string" then __seen[#__seen + 1] = __source end',
    '    return __fn(__source, ...)',
    '  end',
    'end',
    'if type(__base.loadstring) == "function" then __env.loadstring = __wrapLoader(__base.loadstring) end',
    'if type(__base.load) == "function" then __env.load = __wrapLoader(__base.load) end',
    ...(isLuau ? [
      'local __run = function(...)',
      output,
      'end',
      '__base.setfenv(__run, __env)',
      'local __ok, __err = __base.pcall(__run)'
    ] : [
      'local __chunk',
      'if type(__base.setfenv) == "function" then',
      '  __chunk = assert(__base.loadfile(' + JSON.stringify(outputPath) + '))',
      '  __base.setfenv(__chunk, __env)',
      'else',
      '  __chunk = assert(__base.loadfile(' + JSON.stringify(outputPath) + ', "t", __env))',
      'end',
      'local __ok, __err = __base.pcall(__chunk)'
    ]),
    'if not __ok then __base.error(__err, 0) end',
    'for __i = 1, #__seen do',
    '  local __loaderInput = __seen[__i]',
    '  if __loaderInput:find(' + JSON.stringify(secret) + ', 1, true) then __base.error("Original source reached load/loadstring", 0) end',
    '  if #__loaderInput > 4096 then __base.error("Unexpectedly large dynamic loader input", 0) end',
    'end',
    'print("LOAD_HOOK_CHECK", #__seen)'
  ].join(String.fromCharCode(10));

  await writeFile(runnerPath, runner, 'utf8');
  const execution = execFileSync(luaBin, [runnerPath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  }).trim();
  const outputLines = execution.split(String.fromCharCode(10));
  assert.equal(outputLines.length, 2, 'loader-hook probe must print exactly two result lines');
  assert.equal(outputLines[0], String(secret.length), 'loader-hook probe changed runtime output');
  const loadCheckPrefix = 'LOAD_HOOK_CHECK' + String.fromCharCode(9);
  assert.ok(outputLines[1].startsWith(loadCheckPrefix), 'loader-hook probe result line is malformed');
  const loaderCount = Number(outputLines[1].slice(loadCheckPrefix.length));
  assert.ok(Number.isSafeInteger(loaderCount) && loaderCount >= 0, 'loader-hook probe count must be a nonnegative integer');
  process.stdout.write('PASS ' + luaBin + ' loader-hook-source-separation' + String.fromCharCode(10));
}

async function runWorker(source, language) {
  const sourceBytes = Uint8Array.from(Buffer.from(source, 'utf8'));
  return await new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../obfuscate-worker.js', import.meta.url), {
      workerData: { sourceBytes, language },
      transferList: [sourceBytes.buffer],
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 8
      }
    });
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate().catch(() => {});
      reject(new Error('Worker regression test timed out.'));
    }, 180000);
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(result);
    };
    worker.on('message', message => {
      if (message && message.type === 'result') finish(null, message);
    });
    worker.once('error', error => finish(error));
    worker.once('exit', code => {
      if (!settled) finish(new Error('Worker exited before returning a result: ' + code));
    });
  });
}

if (luaBin === 'lua5.1') {
  const sourceUrl = 'https://raw.githubusercontent.com/thodev-212/thohub/a0861f379c4e99f62a3ae8f20092fd1fa9f7c2f2/script.lua';
  const apiUrl = 'https://api.github.com/repos/thodev-212/thohub/contents/script.lua?ref=a0861f379c4e99f62a3ae8f20092fd1fa9f7c2f2';
  let robloxSource = '';
  let lastFetchError = null;

  for (let attempt = 0; attempt < 3 && !robloxSource; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(sourceUrl, { signal: controller.signal });
      if (response.ok) robloxSource = await response.text();
      else lastFetchError = new Error('raw fixture HTTP ' + response.status);
    } catch (error) {
      lastFetchError = error;
    } finally {
      clearTimeout(timeout);
    }
    if (!robloxSource && attempt < 2) await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
  }

  if (!robloxSource) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(apiUrl, {
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28'
        }
      });
      if (!response.ok) throw new Error('GitHub API fixture HTTP ' + response.status);
      const payload = await response.json();
      if (payload && payload.encoding === 'base64' && typeof payload.content === 'string') {
        robloxSource = Buffer.from(payload.content.replace(/\\s/g, ''), 'base64').toString('utf8');
      } else if (typeof payload === 'string') {
        robloxSource = payload;
      }
    } catch (error) {
      lastFetchError = error;
    } finally {
      clearTimeout(timeout);
    }
  }

  assert.ok(robloxSource.length > 0, 'Could not retrieve the pinned Roblox parser regression source: ' + (lastFetchError?.message || 'unknown network error'));
  assert.ok(robloxSource.length > 100000, 'Pinned Roblox regression source is unexpectedly short');

  for (const language of ['auto', 'luau']) {
    const result = await runWorker(robloxSource, language);
    assert.equal(result.ok, true,
      'full Roblox source must pass through the same Worker path as the Discord bot (' +
      language + '): ' + (result.message || 'unknown worker error'));
    assert.ok(result.outputBytes instanceof Uint8Array && result.outputBytes.byteLength > 1000,
      'Worker must transfer complete obfuscator output bytes (' + language + ')');
    const workerOutput = new TextDecoder().decode(result.outputBytes);
    assert.ok(workerOutput.startsWith('-- Protected by Toobf Obfuscator'),
      'Transferred Worker output must preserve the expected obfuscator header (' + language + ')');
    process.stdout.write('PASS full-roblox-script worker ' + language + '\n');
  }
}

await assert.rejects(
  () => obfuscateLua('goto finish\n::finish::', { language: 'lua52' }),
  error => error && /goto\/label/.test(error.message),
  'goto/labels must be rejected explicitly until VM jump semantics are implemented'
);
await assert.rejects(
  () => obfuscateLua('local resource <close> = {}', { language: 'lua54' }),
  error => error && /<close>/.test(error.message),
  'Lua 5.4 close attributes must not be silently compiled without unwinding semantics'
);
await assert.rejects(
  () => obfuscateLua('global explicitGlobal', { language: 'lua55' }),
  error => error && /explicit global declarations/.test(error.message),
  'Lua 5.5 explicit globals must be rejected until their scope semantics are implemented'
);
await assert.rejects(
  () => obfuscateLua('const immutable: number = 1; immutable = 2', { language: 'luau' }),
  error => error && /Không thể gán lại biến/.test(error.message),
  'Luau const bindings must be read-only after initialization'
);
await assert.rejects(
  () => obfuscateLua('const function immutable() return 1 end; immutable = function() return 2 end', { language: 'luau' }),
  error => error && /Không thể gán lại biến/.test(error.message),
  'Luau const function bindings must be read-only after initialization'
);
await assert.rejects(
  () => obfuscateLua('local function immutable(...rest) rest = {} end', { language: 'lua55' }),
  error => error && /Không thể gán lại biến/.test(error.message),
  'Lua 5.5 named vararg binding must be read-only'
);

const parentDownloadController = new AbortController();
const linkedDownload = createDownloadRequestSignal(parentDownloadController.signal, 1000);
parentDownloadController.abort();
assert.equal(linkedDownload.signal.aborted, true, 'parent cancellation must abort the linked download signal');
linkedDownload.cleanup();

const timedDownload = createDownloadRequestSignal(null, 5);
await new Promise(resolve => timedDownload.signal.addEventListener('abort', resolve, { once: true }));
assert.equal(timedDownload.signal.reason?.name, 'TimeoutError', 'download timeout must abort with a timeout error');
timedDownload.cleanup();

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'tdev-vm-smoke-'));

try {
  const previousDataDirectory = process.env.TDEV_DATA_DIR;
  process.env.TDEV_DATA_DIR = join(temporaryDirectory, 'tos-data');
  const {
    hasAcceptedTerms: hasAcceptedTermsTest,
    recordTermsAcceptance: recordTermsAcceptanceTest,
    revokeTermsAcceptance: revokeTermsAcceptanceTest,
    TOS_VERSION
  } = await import('../tos-store.js?smoke-test');
  const tosTestUser = '123456789012345678';
  assert.equal(await hasAcceptedTermsTest(tosTestUser), false, 'new users must not have accepted ToS');
  await Promise.all([
    recordTermsAcceptanceTest(tosTestUser),
    recordTermsAcceptanceTest('123456789012345679'),
    recordTermsAcceptanceTest('123456789012345680')
  ]);
  assert.equal(await hasAcceptedTermsTest(tosTestUser), true, 'accepted ToS must be persisted');
  const tosRecords = JSON.parse(await readFile(join(temporaryDirectory, 'tos-data', 'tos-acceptances.json'), 'utf8'));
  assert.equal(tosRecords[tosTestUser].version, TOS_VERSION, 'accepted ToS version must be stored');
  assert.equal(Object.keys(tosRecords).length, 3, 'concurrent ToS writes must not overwrite other users');
  await revokeTermsAcceptanceTest(tosTestUser);
  assert.equal(await hasAcceptedTermsTest(tosTestUser), false, 'declining ToS must revoke an earlier acceptance');
  if (previousDataDirectory === undefined) delete process.env.TDEV_DATA_DIR;
  else process.env.TDEV_DATA_DIR = previousDataDirectory;

  for (const testCase of cases) {
    if (testCase.onlyRuntime && testCase.onlyRuntime !== luaBin) continue;
    const progressValues = [];
    const output = await obfuscateLua(testCase.source, {
      runtimeProtection: true,
      language: testCase.language,
      onProgress(value) {
        progressValues.push(value);
      }
    });

    assert.ok(progressValues.length >= 5, testCase.name + ': progress stages were not reported');
    assert.equal(progressValues.at(-1), 100, testCase.name + ': progress did not complete');
    assert.ok(progressValues.every((value, index) => index === 0 || value >= progressValues[index - 1]), testCase.name + ': progress must be monotonic');

    assert.equal(typeof output, 'string', testCase.name + ': output must be a string');
    assert.ok(/\b0x[0-9a-f]+\b/i.test(output),
      testCase.name + ': hexadecimal integer literals must be present in the protected runtime');
    assert.doesNotMatch(output, /__sealStringChar/, testCase.name + ': stable string.char alias must not be exposed');
    assert.match(output, /\[[0-9a-f]*0x[0-9a-f]+\]\(/i, testCase.name + ': seal primitive pool must use a hexadecimal lookup slot');
    assert.ok(output.length > 100, testCase.name + ': output is unexpectedly short');
    const sealByteTables = [...output.matchAll(/local\s+[A-Za-z_][A-Za-z0-9_]*=([A-Za-z_][A-Za-z0-9_]*)\([A-Za-z_][A-Za-z0-9_]*\[0x[0-9a-f]+\]\(([^)]*)\),0x[0-9a-f]+,0x[0-9a-f]+\)/gi)];
    assert.ok(sealByteTables.length >= 4,
      testCase.name + ': prefix seal must contain four masked byte tables');
    const prefixSealTables = sealByteTables.slice(0, 4);
    const sealTableByteCounts = prefixSealTables.map(match => match[2].split(',').length);
    assert.deepEqual(sealTableByteCounts, [12, 36, 12, 12],
      testCase.name + ': masked prefix seal byte tables must retain the expected 12 + 36 + 12 + 12 bytes');
    assert.doesNotMatch(output, /local\s+[A-Za-z_][A-Za-z0-9_]*="(?:\\[0-9]{3})+"/,
      testCase.name + ': prefix seal must not expose fixed-width decimal byte strings');

    if (luaBin === 'lua5.1' && testCase.name === 'plain-lua') {
      const sealVectorBytes = prefixSealTables[1];
      const encodedVector = sealVectorBytes[2].split(',');
      assert.equal(encodedVector.length, 36, 'prefix seal vector must retain 36 masked bytes');
      const firstCipherByte = Number.parseInt(encodedVector[0], 16);
      assert.ok(Number.isInteger(firstCipherByte), 'prefix seal vector must use opaque encoded byte values');
      const changedCipherByte = '0x' + ((firstCipherByte + 1) % 256).toString(16);
      const changedVector = [changedCipherByte, ...encodedVector.slice(1)].join(',');
      const tamperedSealOutput = output.replace(sealVectorBytes[0],
        sealVectorBytes[0].replace(sealVectorBytes[2], changedVector));
      const tamperedSealPath = join(temporaryDirectory, 'runtime-build-seal-tampered.lua');
      await writeFile(tamperedSealPath, tamperedSealOutput, 'utf8');
      let sealTamperRejected = false;
      try {
        execFileSync(luaBin, [tamperedSealPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
      } catch {
        sealTamperRejected = true;
      }
      assert.ok(sealTamperRejected, 'changing a masked prefix seal byte must be rejected by the closing VM integrity check');
      process.stdout.write('PASS runtime-build-seal-tamper\n');
    }
    const runtimeCodeWithoutStrings = stripLuaStringLiterals(output);
    const malformedNumericNames = (runtimeCodeWithoutStrings.match(/\b0[A-Za-z_][A-Za-z0-9_]*/g) || [])
      .filter(token => !/^0x[0-9a-f]+$/i.test(token));
    assert.deepEqual(malformedNumericNames, [],
      testCase.name + ': numeric literals must not be split and renamed as identifiers');
    assert.ok(!/(?:==|~=)\s*['"](?:function|number|table|string|boolean)['"]/.test(output),
      testCase.name + ': runtime type-check literals must be fragmented');
    assert.ok(/\bif\s+[A-Za-z_][A-Za-z0-9_]*==\d+\s+then/.test(output),
      testCase.name + ': VM dispatch must compare randomized per-build IDs after the one-time remap');
    for (const oldRoundConstant of ['2654435769', '2246822519', '3040145981', '2722418392']) {
      assert.ok(!output.includes(oldRoundConstant),
        testCase.name + ': fixed ARX round constant leaked into generated output');
    }
    assert.ok(!output.includes('0123456789abcdefghijklmnopqrstuv'),
      testCase.name + ': internal 32-bit XOR width marker should not be emitted');
    assert.ok(!/(?:__ERR|error)\s*\(\s*["']E4[123]["']\s*,\s*0\s*\)/.test(output),
      testCase.name + ': fixed bootstrap failure marker leaked into a decoder error branch');
    assert.ok(!/\berror\s*\(/.test(runtimeCodeWithoutStrings),
      testCase.name + ': bootstrap decoder must use the captured error function, not a global lookup');
    assert.ok(!/\b[A-Za-z_][A-Za-z0-9_]*\s*\(\s*getfenv\s*\)/.test(runtimeCodeWithoutStrings),
      testCase.name + ': getfenv must not be passed directly as the capsule argument');
    assert.ok(!/_ENV\s+or\s+_G\s+or\s*\{\s*\}/.test(runtimeCodeWithoutStrings),
      testCase.name + ': empty global environment fallback must not be emitted');
    assert.ok(!/\bmath\s*\.\s*floor\b/.test(runtimeCodeWithoutStrings),
      testCase.name + ': direct math.floor runtime dependency must not be emitted');
    assert.ok(!/\btable\s*\.\s*concat\b/.test(runtimeCodeWithoutStrings),
      testCase.name + ': table.concat must not be exposed as a plaintext runtime pattern');
    assert.ok(!/\*31\s*\+\s*\([^)]*%65521\)\*17/.test(runtimeCodeWithoutStrings),
      testCase.name + ': fixed flow-integrity formula signature must not be emitted');
    assert.ok(!runtimeCodeWithoutStrings.includes('__runtimeSeed') && !runtimeCodeWithoutStrings.includes('__envText'),
      testCase.name + ': environment identity must not depend on tostring-based fingerprinting');
    for (const fixedIntegrityValue of ['65521', '99991', '2147483647', '2147483629']) {
      assert.ok(!new RegExp('(?:^|[^0-9])' + fixedIntegrityValue + '(?:[^0-9]|$)').test(runtimeCodeWithoutStrings),
        testCase.name + ': fixed integrity constant ' + fixedIntegrityValue + ' leaked into runtime');
    }
    if (testCase.name === 'literal-secrecy-sentinel') {
      assert.ok(!output.includes(testCase.expected),
        testCase.name + ': plaintext string constant leaked into generated output');
    }

    const outputLines = output.split(/\r?\n/);
    assert.equal(outputLines.length, 3, testCase.name + ': expected header, blank line and runtime line');
    assert.ok(output.startsWith('-- Protected by Toobf Obfuscator\n\nreturn(function(...)'), testCase.name + ': runtime wrapper must keep the compact return(function wrapper prefix');
    // Keep this exact header in sync with the branded output generated by obfuscator.js.
    assert.equal(outputLines[0], '-- Protected by Toobf Obfuscator', testCase.name + ': incorrect output header');
    assert.match(output, /\[[^\]]+\]=function\(\.\.\.\)/, testCase.name + ': terminal execution must use a randomized table lookup');
    assert.ok(!outputLines[0].includes('https\\://'), testCase.name + ': output header must not escape the URL scheme');
    assert.equal(outputLines[1], '', testCase.name + ': expected one blank line after the header');
    assert.ok(/^return\(function\(/.test(outputLines[2]), testCase.name + ': outer return wrapper is missing');
    assert.ok(/end\)\(\.\.\.\)$/.test(outputLines[2]), testCase.name + ': outer return wrapper is not closed correctly');
    assert.ok(!/\w+\[11\]\[\w+\]/.test(runtimeCodeWithoutStrings),
      testCase.name + ': constant-pool storage must not use the legacy fixed p[11] lookup');
    assert.ok(!/\breturn\s+\w+\(\s*\w+\s*,\s*\{\s*\}\s*,\s*\{\s*\}\s*,/.test(runtimeCodeWithoutStrings),
      testCase.name + ': VM entry must not expose the legacy direct-return capture signature');
    const runtimeLineWithoutStrings = stripLuaStringLiterals(outputLines[2]);
    assert.ok(!runtimeLineWithoutStrings.includes('getfenv,loadstring,load,') && !runtimeLineWithoutStrings.includes('().byte'), testCase.name + ': raw bootstrap primitive list is still exposed');
    assert.equal((runtimeLineWithoutStrings.match(/\bgetfenv\b/g) || []).length, 1, testCase.name + ': bootstrap must capture the active environment through one getfenv reference');
    assert.ok(!/\b(?:loadstring|load|string|char|byte|error)\b/.test(runtimeLineWithoutStrings), testCase.name + ': bootstrap API names remain visible in generated code');
    assert.ok(outputLines[2].length > 0, testCase.name + ': missing code line');
    const fixedWordRangeLeaks = runtimeLineWithoutStrings.match(/.{0,70}(?:4294967296|4294967295).{0,70}/g) || [];
    assert.equal(fixedWordRangeLeaks.length, 0,
      testCase.name + ': fixed 32-bit range constants leaked into runtime: ' + JSON.stringify(fixedWordRangeLeaks.slice(0, 4)));
    assert.ok(!/\(\d{4,}\s*\*\s*\d{4,}\)\s*\+\s*\(\d{4,}\s*\*\s*\d{4,}\)/.test(runtimeLineWithoutStrings),
      testCase.name + ': large multiply-add constant expression remains visible');
    assert.ok(!/\[\s+\d+\s+\]\s*=/.test(runtimeCodeWithoutStrings), testCase.name + ': opcode tables contain artificial token spacing');
    assert.ok(!/Invalid Base94 payload|Truncated payload|Bytecode integrity failed/.test(output), testCase.name + ': internal decoder messages are exposed in the source');
    assert.ok(!/['"](?=[0-9a-f]{48,}['"])(?=[0-9a-f]*[a-f])[0-9a-f]+['"]/i.test(output), testCase.name + ': long hexadecimal payload literal found');

    const outputPath = join(temporaryDirectory, testCase.name + '.lua');
    await writeFile(outputPath, output, 'utf8');
    const sourcePath = join(temporaryDirectory, testCase.name + '-source.lua');
    if (testCase.differential) {
      await writeFile(sourcePath, testCase.source, 'utf8');
    }

    let execution;
    try {
      execution = execFileSync(luaBin, [outputPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch (error) {
      process.stderr.write('Runtime: ' + luaBin + '\n');
      process.stderr.write('Generated output for ' + testCase.name + ':\n' + output + '\n');
      throw error;
    }

    if (testCase.differential) {
      const sourceExecution = execFileSync(luaBin, [sourcePath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(execution.trim(), sourceExecution.trim(),
        testCase.name + ': obfuscated execution differs from original source execution');
    } else {
      assert.equal(execution.trim(), testCase.expected, testCase.name + ': Lua runtime output mismatch');
    }
    process.stdout.write('PASS ' + luaBin + ' ' + testCase.name + '\n');

    const supportsEnvironmentSandbox = luaBin === 'lua5.1' || luaBin === 'luajit' || /(^|[\\/])luau(?:\.exe)?$/.test(luaBin);
    if (testCase.name === 'plain-lua' && supportsEnvironmentSandbox) {
      const sandboxPath = join(temporaryDirectory, 'plain-lua-roblox-environment.lua');
      const sandboxSource = [
        'local __base = getfenv(0)',
        'local __env = setmetatable({ _G = {} }, { __index = __base })',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        '__run()'
      ].join('\n');
      await writeFile(sandboxPath, sandboxSource, 'utf8');
      const sandboxExecution = execFileSync(luaBin, [sandboxPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(sandboxExecution.trim(), testCase.expected,
        testCase.name + ': output must work when Roblox-style _G is a separate shared table');
      process.stdout.write('PASS ' + luaBin + ' plain-lua-roblox-environment\n');

      const guardPath = join(temporaryDirectory, 'plain-lua-custom-environment-tostring.lua');
      const guardSource = [
        'local __base = getfenv(0)',
        'local __calls = 0',
        'local __env = setmetatable({ _G = {} }, {',
        '  __index = __base,',
        '  __tostring = function() __calls = __calls + 1; return "environment-" .. __calls end',
        '})',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        'local __ok, __error = pcall(__run)',
        'if not __ok then error("Custom environment tostring broke protected output: " .. tostring(__error)) end',
        'if __calls ~= 0 then error("Protected runtime must not stringify the environment") end'
      ].join('\n');
      await writeFile(guardPath, guardSource, 'utf8');
      const customEnvironmentExecution = execFileSync(luaBin, [guardPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(customEnvironmentExecution.trim(), testCase.expected,
        testCase.name + ': custom environment tostring must not affect valid execution');
      process.stdout.write('PASS ' + luaBin + ' custom-environment-tostring\n');
      const noMathPath = join(temporaryDirectory, 'plain-lua-without-math-global.lua');
      const noMathSource = [
        'local __base = getfenv(0)',
        'local __env = setmetatable({ _G = {} }, {',
        '  __index = function(_, key)',
        '    if key == "math" then error("unexpected math global lookup") end',
        '    return __base[key]',
        '  end',
        '})',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        '__run()'
      ].join('\n');
      await writeFile(noMathPath, noMathSource, 'utf8');
      const noMathExecution = execFileSync(luaBin, [noMathPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(noMathExecution.trim(), testCase.expected,
        testCase.name + ': runtime must not depend on the math global');
      assert.ok(!/local __E=_ENV or _G or \{\}/.test(output),
        testCase.name + ': bootstrap must not fabricate an empty global environment');
      process.stdout.write('PASS ' + luaBin + ' runtime-without-math-global\n');
      if (luaBin === 'lua5.1') {
        const noBitApiPath = join(temporaryDirectory, 'plain-lua-without-bit-apis.lua');
        const noBitApiSource = [
          'local __base = getfenv(0)',
          'local __env = setmetatable({ _G = {} }, {',
          '  __index = function(_, key)',
          '    if key == "loadstring" or key == "load" or key == "bit" or key == "bit32" then return nil end',
          '    return __base[key]',
          '  end',
          '})',
          'local __run = function(...)',
          output,
          'end',
          'setfenv(__run, __env)',
          '__run()'
        ].join('\n');
        await writeFile(noBitApiPath, noBitApiSource, 'utf8');
        const noBitApiExecution = execFileSync(luaBin, [noBitApiPath], {
          encoding: 'utf8',
          timeout: 30000,
          maxBuffer: 4 * 1024 * 1024
        });
        assert.equal(noBitApiExecution.trim(), testCase.expected,
          testCase.name + ': HMAC integrity must work without load/loadstring/bit/bit32');
        process.stdout.write('PASS ' + luaBin + ' hmac-without-bit-apis\n');
      }
      const hookCases = [
        ['string-byte', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.byte = function() return 0 end; __env.string = __string']],
        ['string-char', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.char = function() return "" end; __env.string = __string']],
        ['string-sub', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.sub = function() return "" end; __env.string = __string']],
        ['table-concat', ['local __table = {}; for k, v in pairs(__base.table) do __table[k] = v end; __table.concat = function() return "" end; __env.table = __table']],
        ['tonumber', ['__env.tonumber = function() return 0 end']],
        ['type', ['__env.type = function() return "table" end']],
        ['select', ['__env.select = function() return 0 end']],
        ['pairs', ['__env.pairs = function() return function() return nil end, {}, nil end']],
        ['next', ['__env.next = function() return nil end']],
        ['getmetatable', ['__env.getmetatable = function() return {} end']],
        ['unpack', ['local __table = {}; for k, v in pairs(__base.table) do __table[k] = v end; __table.unpack = function() return nil end; __env.table = __table; __env.unpack = function() return nil end']],
        ['tostring', ['__env.tostring = function() return "hooked" end']],
        ['pcall', ['__env.pcall = function() return true, 1 end']],
        ['error', ['__env.error = function() return nil end']]
      ];
      for (const [hookName, overrides] of hookCases) {
        await assertHookedPrimitiveRejected(luaBin, temporaryDirectory, output, hookName, overrides);
      }

    }
  if (testCase.name === 'plain-lua' && ['lua5.2', 'lua5.3', 'lua5.4', 'lua'].includes(luaBin)) {
    const loadEnvironmentPath = join(temporaryDirectory, 'plain-lua-load-environment.lua');
    const loadEnvironmentSource = [
      'local __env = setmetatable({}, { __index = _G })',
      'local __run = assert(loadfile(' + JSON.stringify(outputPath) + ', "t", __env))',
      '__run()'
    ].join('\n');
    await writeFile(loadEnvironmentPath, loadEnvironmentSource, 'utf8');
    const loadEnvironmentExecution = execFileSync(luaBin, [loadEnvironmentPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(loadEnvironmentExecution.trim(), testCase.expected,
      testCase.name + ': output must use the _ENV supplied to loadfile on Lua 5.2+');
    process.stdout.write('PASS ' + luaBin + ' loadfile-custom-environment\n');
  }
  }
  await assertLoadHooksDoNotReceiveSource(luaBin, temporaryDirectory);

  if (luaBin === 'lua5.1' || luaBin === 'luau') {
  // Keep payload above the native encoder's 256 KiB activation threshold.
  // Measure execution startup as well as generation, not only output correctness.
  const largePayloadBytes = 288 * 1024;
  const largePayloadSource = 'local payload = "' + 'L'.repeat(largePayloadBytes) + '"; print(#payload)';
  const largePayloadStartedAt = process.hrtime.bigint();
  const largePayloadOutput = await obfuscateLua(largePayloadSource, { language: 'lua51', runtimeProtection: true });
  const largePayloadElapsedMs = Number(process.hrtime.bigint() - largePayloadStartedAt) / 1000000;
  assert.ok(largePayloadOutput.length > largePayloadBytes * 1.2,
    'large string payload must remain substantially encoded, not collapse to a tiny output');
  const largePayloadPath = join(temporaryDirectory, 'large-payload-performance.lua');
  await writeFile(largePayloadPath, largePayloadOutput, 'utf8');
  const largeExecutionStartedAt = process.hrtime.bigint();
  const largePayloadExecution = execFileSync(luaBin, [largePayloadPath], {
    encoding: 'utf8',
    timeout: 22000,
    maxBuffer: 4 * 1024 * 1024
  });
  const largeExecutionElapsedMs = Number(process.hrtime.bigint() - largeExecutionStartedAt) / 1000000;
  assert.equal(largePayloadExecution.trim(), String(largePayloadBytes),
    'large payload must decode and execute with the original semantics');
  // Shared CI runners have variable CPU scheduling. Preserve a hard ceiling,
  // but leave 6 seconds of headroom over the prior 12-second limit; exact output
  // correctness and the separate Roblox menu bootstrap smoke test remain mandatory.
  assert.ok(largeExecutionElapsedMs < 18000,
    'large payload startup exceeded the 18-second CI wall-clock ceiling: ' + largeExecutionElapsedMs.toFixed(1) + ' ms');
  process.stdout.write('PASS large-payload-startup | input=' + largePayloadBytes +
    'B | output=' + Buffer.byteLength(largePayloadOutput, 'utf8') +
    'B | generation=' + largePayloadElapsedMs.toFixed(1) +
    'ms | execution=' + largeExecutionElapsedMs.toFixed(1) + 'ms\\n');
  }

  const menuSource = [
    'local created = 0',
    'Instance = { new = function(className) created = created + 1; return { ClassName = className, Enabled = false, Parent = nil, Activated = false } end }',
    'local services = {}',
    'game = { GetService = function(self, name) services[name] = services[name] or { Name = name }; return services[name] end }',
    'local screen = Instance.new("ScreenGui")',
    'local button = Instance.new("TextButton")',
    'screen.Parent = game:GetService("CoreGui")',
    'button.Parent = screen',
    'function button:Activate() self.Activated = true end',
    'button:Activate()',
    'screen.Enabled = true',
    'print("THODEV_MENU_BOOT_OK", created, screen.Enabled, button.Activated, screen.Parent.Name)'
  ].join('\n');
  const menuSourcePath = join(temporaryDirectory, 'menu-source.lua');
  await writeFile(menuSourcePath, menuSource, 'utf8');
  const menuExpected = execFileSync(luaBin, [menuSourcePath], {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 1024 * 1024
  }).trim();
  const menuOutput = await obfuscateLua(menuSource, { language: 'luau', runtimeProtection: true });
  const menuOutputPath = join(temporaryDirectory, 'menu-obfuscated.lua');
  await writeFile(menuOutputPath, menuOutput, 'utf8');
  const menuExecution = execFileSync(luaBin, [menuOutputPath], {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 4 * 1024 * 1024
  }).trim();
  assert.equal(menuExecution, menuExpected,
    'game-style service and GUI instance initialization must survive Luau obfuscation');
  assert.ok(!menuOutput.includes('4,3,6,12,10,11,1,8,9,7,5,2'),
    'stable leading permutation signature must not be emitted anywhere in the runtime output');
  assert.ok(!menuOutput.includes('THODEV_MENU_BOOT_OK') &&
    !menuOutput.includes('ScreenGui') &&
    !menuOutput.includes('TextButton') &&
    !menuOutput.includes('CoreGui'),
    'menu marker, GUI class names and service name must not be trivially recoverable from output');
  process.stdout.write('PASS roblox-menu-bootstrap-smoke | ' + menuExecution + '\\n');

  const randomizedSource = [
    'local total = 0',
    'for i = 1, 120 do',
    '  if i % 3 == 0 then total = total + i * 2 else total = total + i end',
    'end',
    'local marker = "THODEV_RANDOMIZED_BUILD_SENTINEL_9C71"',
    'print(total, #marker)'
  ].join('\n');
  let randomizedExpectedTotal = 0;
  for (let i = 1; i <= 120; i++) randomizedExpectedTotal += i % 3 === 0 ? i * 2 : i;
  const randomizedExpected = randomizedExpectedTotal + '\t' + 'THODEV_RANDOMIZED_BUILD_SENTINEL_9C71'.length;
  const randomizedOutputs = new Set();
  let randomizedOutputBytes = 0;
  const randomizedGenerationSamples = [];
  const randomizedExecutionSamples = [];
  const medianMs = samples => {
    const sorted = samples.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  for (let iteration = 0; iteration < 5; iteration++) {
    const generationStartedAt = process.hrtime.bigint();
    const randomizedOutput = await obfuscateLua(randomizedSource, { language: 'lua51', runtimeProtection: true });
    randomizedGenerationSamples.push(Number(process.hrtime.bigint() - generationStartedAt) / 1000000);
    randomizedOutputs.add(randomizedOutput);
    randomizedOutputBytes += Buffer.byteLength(randomizedOutput, 'utf8');
    assert.ok(!randomizedOutput.includes('THODEV_RANDOMIZED_BUILD_SENTINEL_9C71'), 'randomized string sentinel must remain encrypted');
    const randomizedPath = join(temporaryDirectory, 'randomized-build-' + iteration + '.lua');
    await writeFile(randomizedPath, randomizedOutput, 'utf8');
    const runStartedAt = process.hrtime.bigint();
    const randomizedExecution = execFileSync(luaBin, [randomizedPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    randomizedExecutionSamples.push(Number(process.hrtime.bigint() - runStartedAt) / 1000000);
    assert.equal(randomizedExecution.trim(), randomizedExpected, 'randomized build ' + iteration + ' changed source behavior');
  }
  assert.ok(randomizedOutputs.size > 1, 'independent builds must produce polymorphic outputs');
  process.stdout.write('PASS randomized-obfuscation x5 | outputs=' + randomizedOutputs.size + '/5 | avg-output=' + (randomizedOutputBytes / 5).toFixed(0) + 'B | median-generation=' + medianMs(randomizedGenerationSamples).toFixed(1) + 'ms | median-execution=' + medianMs(randomizedExecutionSamples).toFixed(1) + 'ms\n');
  const cffStatements = ['local total = 0'];
  let cffExpectedTotal = 0;
  for (let i = 1; i <= 48; i++) {
    const value = i * 7 + 13;
    cffStatements.push('do local value' + i + ' = ' + value + '; if value' + i + ' % 3 == 0 then total = total + value' + i + ' * 2 else total = total - value' + i + ' end end');
    cffExpectedTotal += value % 3 === 0 ? value * 2 : -value;
  }
  cffStatements.push('print(total)');
  const cffStressSource = cffStatements.join('\n');
  const cffSourcePath = join(temporaryDirectory, 'cff-stress-source.lua');
  await writeFile(cffSourcePath, cffStressSource, 'utf8');
  const cffSourceExecution = execFileSync(luaBin, [cffSourcePath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(cffSourceExecution.trim(), String(cffExpectedTotal), 'CFF stress source produced an unexpected result');
  const cffGenerationSamples = [];
  const cffExecutionSamples = [];
  let cffOutputBytes = 0;
  for (let iteration = 0; iteration < 3; iteration++) {
    const cffGenerationStartedAt = process.hrtime.bigint();
    const cffOutput = await obfuscateLua(cffStressSource, { language: 'lua51', runtimeProtection: true });
    cffGenerationSamples.push(Number(process.hrtime.bigint() - cffGenerationStartedAt) / 1000000);
    cffOutputBytes += Buffer.byteLength(cffOutput, 'utf8');
    const cffOutputPath = join(temporaryDirectory, 'cff-stress-' + iteration + '.lua');
    await writeFile(cffOutputPath, cffOutput, 'utf8');
    const cffRunStartedAt = process.hrtime.bigint();
    const cffExecution = execFileSync(luaBin, [cffOutputPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    cffExecutionSamples.push(Number(process.hrtime.bigint() - cffRunStartedAt) / 1000000);
    assert.equal(cffExecution.trim(), cffSourceExecution.trim(),
      'CFF stress output ' + iteration + ' changed multi-branch control-flow behavior');
  }
  process.stdout.write('PASS control-flow-stress x3 | branches=48 | avg-output=' + (cffOutputBytes / 3).toFixed(0) + 'B | median-generation=' + medianMs(cffGenerationSamples).toFixed(1) + 'ms | median-execution=' + medianMs(cffExecutionSamples).toFixed(1) + 'ms\n');
  const heartbeatSource = [
    'local total = 0',
    'local function heartbeat(dt)',
    '  for i = 1, 240 do',
    '    if i % 3 == 0 then total = total + i * dt else total = total + i end',
    '  end',
    'end',
    'for frame = 1, 60 do heartbeat(1 / 60) end',
    'print(string.format("%.4f", total))'
  ].join('\n');
  const heartbeatSourcePath = join(temporaryDirectory, 'heartbeat-source.lua');
  await writeFile(heartbeatSourcePath, heartbeatSource, 'utf8');
  const heartbeatExpected = execFileSync(luaBin, [heartbeatSourcePath], {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 1024 * 1024
  }).trim();
  const heartbeatOutput = await obfuscateLua(heartbeatSource, {
    language: 'auto',
    runtimeProtection: true
  });
  const heartbeatOutputPath = join(temporaryDirectory, 'heartbeat-obfuscated.lua');
  await writeFile(heartbeatOutputPath, heartbeatOutput, 'utf8');
  const heartbeatStartedAt = process.hrtime.bigint();
  const heartbeatExecution = execFileSync(luaBin, [heartbeatOutputPath], {
    encoding: 'utf8',
    timeout: 12000,
    maxBuffer: 4 * 1024 * 1024
  }).trim();
  const heartbeatElapsedMs = Number(process.hrtime.bigint() - heartbeatStartedAt) / 1000000;
  assert.equal(heartbeatExecution, heartbeatExpected,
    'repeated callback/tight-loop execution must preserve original results');
  assert.ok(heartbeatElapsedMs < 10000,
    'obfuscated callback/tight-loop test exceeded the 10-second runtime ceiling');
  process.stdout.write('PASS heartbeat-runtime-budget | elapsed=' + heartbeatElapsedMs.toFixed(1) + 'ms\n');

  const concurrentBuildSources = [
    { source: 'local value = 11; print(value * 2)', expected: '22' },
    { source: 'local value = 37; print(value + 5)', expected: '42' }
  ];
  const concurrentBuildOutputs = await Promise.all(concurrentBuildSources.map(item =>
    obfuscateLua(item.source, { language: 'auto', runtimeProtection: true })
  ));
  for (let index = 0; index < concurrentBuildOutputs.length; index++) {
    const outputPath = join(temporaryDirectory, 'concurrent-build-' + index + '.lua');
    await writeFile(outputPath, concurrentBuildOutputs[index], 'utf8');
    const execution = execFileSync(luaBin, [outputPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(execution.trim(), concurrentBuildSources[index].expected,
      'concurrent obfuscation build ' + index + ' must keep its own per-build cipher constants');
  }
  process.stdout.write('PASS concurrent-build-context x2\\n');

  if (luaBin === 'lua5.1') {
    const tamperCase = makeTamperRegressionSource();
    const tamperOutput = await obfuscateLua(tamperCase.source, {
      runtimeProtection: true,
      language: 'lua51'
    });
    assert.ok(!tamperOutput.includes('THODEV_TAMPER_SENTINEL_'),
      'tamper regression source literals must not appear in clear text');
    const intactPath = join(temporaryDirectory, 'payload-integrity-intact.lua');
    await writeFile(intactPath, tamperOutput, 'utf8');
    const intactExecution = execFileSync(luaBin, [intactPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(intactExecution.trim(), tamperCase.expected,
      'large obfuscated payload must execute before tampering');

    const tamperedPath = join(temporaryDirectory, 'payload-integrity-tampered.lua');
    await writeFile(tamperedPath, mutateLongestLuaStringLiteral(tamperOutput), 'utf8');
    let tamperRejected = false;
    try {
      execFileSync(luaBin, [tamperedPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch {
      tamperRejected = true;
    }
    assert.ok(tamperRejected, 'modified encoded payload must be rejected by runtime integrity checks');
    process.stdout.write('PASS ' + luaBin + ' payload-tamper-integrity\n');
  }

} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
