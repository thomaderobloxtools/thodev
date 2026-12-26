// obfuscator.js
// Thodev 1.0.1 core - pipeline facade. The obfuscation core lives in ./obf/* modules:
// front-core (lexer/parser), vm-defs, transforms+compiler, payload-pipeline,
// runtime-generator, composite-transport.
import { randomFillSync } from 'node:crypto';
import { randomInteger, tokenizeLua, LuaParser } from './obf/front-core.js';
import { assignOperandLayouts, validatePrototypeTree, randomizeConstantPool, fuseSuperoperators, LuaBytecodeCompiler, flattenControlFlow, randomizeRegisterLayout } from './obf/transforms.js';
import { BUILD_CONTEXT, createBuildBootstrapErrorCodes, createBuildArxConstants, createPayloadAlphabet, createPayloadSBox, createKeyCapsule, createFlowGuardParameters, createCanaryPuzzles, createIntegrityParameters, createDualOpcodeMaps, assignDualVmKinds, applyVmInstructionMutation, injectJunkCode, assignOpcodeBuckets, createPayloadRegionAuthentication, encodeNumericPayload } from './obf/payload-pipeline.js';
import { generateLuaRuntime } from './obf/runtime-generator.js';

// ============================================================
function computeStreamKeys(keys) {
  return {
    W0: (keys.payloadFirstKey + keys.payloadSecondKey * 7919 + 13) % 4294967296,
    W1: (keys.operandKey * 104729 + keys.payloadFirstKey * 227 + 5) % 4294967296,
    W2: (keys.payloadSecondKey * 3571 + keys.rollSeed * 101 + 3) % 4294967296,
    W3: (keys.payloadFirstKey * keys.payloadSecondKey + keys.rollSeed * keys.rollSeed + 9973) % 4294967296,
    dseed: (keys.firstKey * 131 + keys.secondKey * 61 + keys.bytecodeKey * 29 + keys.operandKey * 17 + 7) % 65537,
    keyA: keys.firstKey,
    keyB: keys.secondKey
  };
}

export async function obfuscateLua(source, options = {}) {
  const buildContext = {
    arxConstants: createBuildArxConstants(),
    bootstrapErrorCodes: createBuildBootstrapErrorCodes()
  };
  return BUILD_CONTEXT.run(buildContext, async () => {
  const reportProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  let tokens;
  try {
    tokens = tokenizeLua(source, { language: options && options.language });
  } catch (error) {
    if (error && typeof error === 'object' && !error.dialect) {
      error.dialect = options && options.language ? options.language : 'auto';
    }
    throw error;
  }
  reportProgress(10);
  const parser = new LuaParser(tokens);
  let ast;
  try {
    ast = parser.parse();
  } catch (error) {
    if (error && typeof error === 'object' && !error.dialect) {
      error.dialect = tokens.dialect || 'lua51';
    }
    throw error;
  }
  reportProgress(20);
  const compiler = new LuaBytecodeCompiler(null, null, tokens.dialect || 'lua51');
  for (const stmt of ast.body) compiler.compileStmt(stmt);
  const prototype = compiler.compileFunction();
  reportProgress(38);
  assignDualVmKinds(prototype, randomInteger(1, 2));
  const cffPassCount = prototype.soa.opcodes.length > 12000 ? 0 : 1;
  flattenControlFlow(prototype, cffPassCount);
  randomizeRegisterLayout(prototype);
  fuseSuperoperators(prototype);
  applyVmInstructionMutation(prototype);
  injectJunkCode(prototype);
  randomizeConstantPool(prototype);
  assignOperandLayouts(prototype);
  validatePrototypeTree(prototype);
  reportProgress(58);
  const opcodeMaps = createDualOpcodeMaps();
  const buckets = {
    OPAL: assignOpcodeBuckets(opcodeMaps.OPAL),
    ONYX: assignOpcodeBuckets(opcodeMaps.ONYX)
  };
  const puzzles = createCanaryPuzzles();
  const seeds = { sA: puzzles.values[0], sB: puzzles.values[1], sC: puzzles.values[2], sD: puzzles.values[3] };
  const keys = {
    firstKey: randomInteger(1, 255),
    secondKey: randomInteger(1, 255),
    bytecodeKey: randomInteger(1, 255),
    operandKey: randomInteger(1, 255),
    payloadFirstKey: randomInteger(1, 255),
    payloadSecondKey: randomInteger(1, 255),
    rollSeed: randomInteger(1, 255),
    flowKeyA: randomInteger(1, 255),
    flowKeyB: randomInteger(1, 255),
    flowGuard: createFlowGuardParameters(),
    integrity: createIntegrityParameters(),
    payloadSBox: createPayloadSBox(),
    alphabet: createPayloadAlphabet(),
    seeds,
    buckets,
    puzzles
  };
  const payloadCipherKey = new Uint8Array(32);
  const payloadCipherNonce = new Uint8Array(12);
  randomFillSync(payloadCipherKey);
  randomFillSync(payloadCipherNonce);
  keys.payloadCipher = { key: payloadCipherKey, nonce: payloadCipherNonce };
  keys.capsule = createKeyCapsule(keys, seeds);
  keys.stream = computeStreamKeys(keys);
  reportProgress(66);
  return await generateLuaRuntime(prototype, opcodeMaps, keys, {
    runtimeProtection: !(options && options.runtimeProtection === false),
    onProgress: reportProgress
  });
  });
}


// Public API preserved for existing importers (tests, worker, web API).
export { assignOperandLayouts, validatePrototypeTree, randomizeConstantPool };
export { createPayloadRegionAuthentication, encodeNumericPayload };
