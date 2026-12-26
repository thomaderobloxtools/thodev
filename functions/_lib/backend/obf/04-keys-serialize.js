import { LuaToolError, VM_OPCODE_NAMES, VM_POLYMORPHIC_BY_BASE, VM_STACK_BY_BASE, arxHalf, encodeBootstrapLiteral, getArxConstants, randomInteger, randomizeRegisterLayout, stringToUtf8Bytes, vmInvariantFailure, xorByte, xorInt } from './03-cipher-payload.js';
export * from './03-cipher-payload.js';
function constantByteMask(keys, constantIndex, byteIndex) {
  const ci = constantIndex, bi = byteIndex;
  const m1 = (keys.firstKey + ((ci % 256) * 43) % 256 + ((bi % 256) * 29) % 256) % 256;
  const m2 = xorByte(keys.secondKey, (((ci % 128) * 19 + (bi % 128) * 71)) % 256);
  const m3 = (keys.firstKey + keys.secondKey + ((((ci % 251) * (bi % 251)) % 251) * 13) % 251 + (ci % 97)) % 256;
  return [m1, m2, m3];
}

function encodeConstantByte(value, keys, constantIndex, byteIndex) {
  const [m1, m2, m3] = constantByteMask(keys, constantIndex, byteIndex);
  return xorByte(xorByte(xorByte(value, m1), m2), m3);
}

// Capsule: 9 byte key XOR với mask ARX phái sinh từ 4 seed puzzle (2 half-round
// để mask phụ thuộc thực sự vào idx)
function createKeyCapsule(keys, seeds) {
  const values = [keys.firstKey, keys.secondKey, keys.bytecodeKey, keys.operandKey, keys.payloadFirstKey, keys.payloadSecondKey, keys.rollSeed, keys.flowKeyA, keys.flowKeyB];
  const rc = getArxConstants();
  const capsule = [];
  for (let i = 1; i <= 9; i++) {
    let [w0, w1, w2, w3] = arxHalf(seeds.sA, seeds.sB, (seeds.sC + i) % 4294967296, seeds.sD, rc.A1, rc.A2);
    [w0, w1, w2, w3] = arxHalf(w0, w1, (w2 + i) % 4294967296, w3, rc.B1, rc.B2);
    // mask lấy từ TOÀN BỘ 4 từ trạng thái để mọi bit của idx đều tham gia
    const mask = (w0 + w1 * 3 + w2 * 5 + w3 * 7) % 256;
    capsule.push(xorByte(values[i - 1], mask));
  }
  return capsule;
}

// Chuỗi canary + chuỗi puzzle → 4 seed (giá trị tính cả 2 bên giống nhau)
function createFlowGuardParameters() {
  const modulus = randomInteger(50021, 65520);
  const coefficients = Array.from({ length: 8 }, () => randomInteger(1, modulus - 1));
  const slots = Array.from({ length: 9 }, (_, index) => index + 1);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  const table = new Array(9);
  for (let i = 0; i < coefficients.length; i++) table[slots[i] - 1] = coefficients[i];
  table[slots[8] - 1] = modulus;
  return { modulus, coefficients, slots, table };
}
function createCanaryPuzzles() {
  const pool = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const strings = [];
  const values = [];
  for (let s = 0; s < 4; s++) {
    const len = randomInteger(28, 44);
    let str = '';
    for (let i = 0; i < len; i++) str += pool[randomInteger(0, pool.length - 1)];
    strings.push(str);
    values.push(randomInteger(1, 255));
  }
  const checksumModulus = randomInteger(90001, 99990);
  return { strings, values, checksumModulus };
}

function createIntegrityParameters() {
  const payloadModulusA = randomInteger(2147000000, 2147483646);
  let payloadModulusB;
  do { payloadModulusB = randomInteger(2147000000, 2147483628); }
  while (payloadModulusB === payloadModulusA);
  return {
    hashModulus: randomInteger(2147000000, 2147483646),
    payloadModulusA,
    payloadModulusB,
    payloadMultiplierA: randomInteger(60001, 90001),
    payloadMultiplierB: randomInteger(100003, 180001),
    payloadPositionModulus: randomInteger(60013, 65520)
  };
}

function createDualOpcodeMaps() {
  const avail = Array.from({ length: 256 }, (_, i) => i);
  for (let i = avail.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [avail[i], avail[j]] = [avail[j], avail[i]];
  }
  const OPAL = {}, ONYX = {};
  VM_OPCODE_NAMES.forEach((name, index) => {
    OPAL[name] = avail[index];
    ONYX[name] = avail[index + VM_OPCODE_NAMES.length];
  });
  return { OPAL, ONYX };
}

function assignDualVmKinds(prototype, preferred = 0) {
  prototype.vmKind = preferred === 1 || preferred === 2 ? preferred : randomInteger(1, 2);
  for (const child of prototype.functions || []) {
    assignDualVmKinds(child, randomInteger(1, 2));
  }
  return prototype;
}


function applyVmInstructionMutation(prototype) {
  const visit = p => {
    const stackFamily = p.vmKind === 2;
    for (let i = 0; i < p.soa.opcodes.length; i++) {
      const name = p.soa.opcodes[i];
      if (stackFamily) {
        const stackVariant = VM_STACK_BY_BASE[name];
        if (stackVariant && randomInteger(0, 99) < 80) p.soa.opcodes[i] = stackVariant;
      } else {
        const polyVariant = VM_POLYMORPHIC_BY_BASE[name];
        if (polyVariant && randomInteger(0, 99) < 66) p.soa.opcodes[i] = polyVariant;
      }
    }
    for (const child of p.functions || []) visit(child);
  };
  visit(prototype);
  return prototype;
}

function encodeNumberExpression(n, _runtimeProtection = true) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return String(n);
  const text = Object.is(n, -0) ? '-0.0' : String(n);
  return `__tonumber(${encodeBootstrapLiteral(text)})`;
}

function replaceLuaNumericLiteral(source, target, replacement) {
  let out = '';
  let i = 0;
  const longEnd = start => {
    const opener = source.slice(start).match(/^\[(=*)\[/);
    if (!opener) return -1;
    const close = ']' + opener[1] + ']';
    const found = source.indexOf(close, start + opener[0].length);
    return found < 0 ? source.length : found + close.length;
  };
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const quote = ch, start = i++;
      while (i < source.length) {
        const current = source[i++];
        if (current === '\\' && i < source.length) i++;
        else if (current === quote) break;
      }
      out += source.slice(start, i);
      continue;
    }
    if (ch === '-' && source[i + 1] === '-') {
      const end = source[i + 2] === '[' ? longEnd(i + 2) : -1;
      if (end >= 0) {
        out += source.slice(i, end);
        i = end;
      } else {
        const newline = source.indexOf('\n', i);
        const endLine = newline < 0 ? source.length : newline;
        out += source.slice(i, endLine);
        i = endLine;
      }
      continue;
    }
    if (ch === '[') {
      const end = longEnd(i);
      if (end >= 0) {
        out += source.slice(i, end);
        i = end;
        continue;
      }
    }
    const before = i ? source[i - 1] : '';
    const after = source[i + target.length] || '';
    if (source.startsWith(target, i) &&
        !/[A-Za-z0-9_.]/.test(before) &&
        !/[A-Za-z0-9_.]/.test(after)) {
      out += replacement;
      i += target.length;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

// ============================================================
// JUNK CODE INJECTION — dead code + flow noise (kiểu Luraph)
// Chèn lệnh rác không side-effect vào dòng lệnh, remap mọi jump target.
// Chạy SAU randomizeRegisterLayout nên không đụng độ xáo trộn register.
// ============================================================
function injectJunkCode(p) {
  injectJunkPrototype(p);
  return p;
}

function injectJunkPrototype(p) {
  const n = p.soa.opcodes.length;
  const junkRatio = n > 50000 ? 0.0002 : n > 12000 ? 0.0005 : n > 2000 ? 0.001 : 0.002;
  const maxJunk = Math.min(Math.floor(n * junkRatio), 64);
  if (maxJunk === 0) {
    for (const child of p.functions || []) injectJunkPrototype(child);
    return;
  }
  const junkChance = Math.max(1, Math.min(2, Math.ceil(maxJunk / n * 100)));
  const rj1 = p.maxRegister + 1;
  const rj2 = p.maxRegister + 2;
  p.maxRegister += 2;

  // Hằng số rác cho LOADK (index 1-based trong constants)
  const junkConstIdx = [];
  const junkConstCount = Math.min(16, Math.max(3, Math.floor(n / 32)) + 3);
  for (let k = 0; k < junkConstCount; k++) {
    p.constants.push({ type: 'Number', value: randomInteger(1, 999983) });
    junkConstIdx.push(p.constants.length);
  }

  const makeJunk = () => {
    const kind = randomInteger(0, 4);
    switch (kind) {
      case 0: return { name: 'NOP', a: 0, b: 0, c: 0, d: 0 };
      case 1: return { name: 'LOADNIL', a: rj1, b: 0, c: 0, d: 0 };
      case 2: return randomInteger(0, 1) === 0
        ? { name: 'MOVE', a: rj1, b: rj2, c: 0, d: 0 }
        : { name: 'MOVE', a: rj2, b: rj1, c: 0, d: 0 };
      case 3: return { name: 'LOADK', a: rj1, b: junkConstIdx[randomInteger(0, junkConstIdx.length - 1)], c: 0, d: 0 };
      default: return randomInteger(0, 1) === 0
        ? { name: 'ADD', a: rj1, b: rj1, c: rj2, d: 0 }
        : { name: 'SUB', a: rj2, b: rj2, c: rj1, d: 0 };
    }
  };
  const opcodes = [], regA = [], regB = [], regC = [], regD = [];
  const junkBefore = new Array(n + 1).fill(0);
  const leadingJunk = 0;
  const trailingJunk = 0;
  let inserted = leadingJunk;
  for (let i = 0; i < leadingJunk; i++) { opcodes.push('NOP'); regA.push(0); regB.push(0); regC.push(0); regD.push(0); }
  for (let i = 0; i < n; i++) {
    if (inserted < maxJunk && randomInteger(0, 99) < junkChance) {
      const j = makeJunk();
      // Nhóm arithmetic rác phải khởi tạo junk regs bằng LOADK trước khi đọc,
      // tránh nil arithmetic khi register chưa từng được ghi
      const group = (j.name === 'ADD' || j.name === 'SUB') ? [
        { name: 'LOADK', a: j.b, b: junkConstIdx[randomInteger(0, junkConstIdx.length - 1)], c: 0, d: 0 },
        { name: 'LOADK', a: j.c, b: junkConstIdx[randomInteger(0, junkConstIdx.length - 1)], c: 0, d: 0 },
        j
      ] : [j];
      for (const inst of group) {
        opcodes.push(inst.name); regA.push(inst.a); regB.push(inst.b); regC.push(inst.c); regD.push(inst.d);
        inserted++;
      }
    }
    junkBefore[i] = inserted;
    opcodes.push(p.soa.opcodes[i]);
    regA.push(p.soa.regA[i]); regB.push(p.soa.regB[i]); regC.push(p.soa.regC[i]); regD.push(p.soa.regD[i]);
  }
  junkBefore[n] = inserted;
  for (let i = 0; i < trailingJunk; i++) { opcodes.push('NOP'); regA.push(0); regB.push(0); regC.push(0); regD.push(0); }

  p.soa = { opcodes, regA, regB, regC, regD };

  // Remap jump target: target t cũ (1-based trên dòng lệnh thật) sang đánh số mới.
  // Lệnh thật thứ i (0-based) giờ nằm tại pc = i + 1 + junkBefore[i].
  for (let i = 0; i < n; i++) {
    const newIdx = i + junkBefore[i];
    const name2 = p.soa.opcodes[newIdx];
    const field = name2 === 'JMP' ? 'regA' : name2 === 'JMPIF' || name2 === 'JMPIFNOT' ? 'regB' : name2 === 'FORLOOP' ? 'regD' : name2 === 'TFORLOOP' ? 'regC' : null;
    if (!field) continue;
    const t = p.soa[field][newIdx];
    if (t === undefined || t === 0) continue;
    p.soa[field][newIdx] = (t <= n) ? t + junkBefore[t - 1] : n + inserted + trailingJunk + 1;
  }

  for (const child of p.functions) injectJunkPrototype(child);
}

// ============================================================
// SERIALIZER v2
// ============================================================
function appendVarint(t, v) {
  if (!Number.isSafeInteger(v) || v < 0) throw new Error('Varint không hợp lệ.');
  do {
    let b = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) b += 128;
    t.push(b);
  } while (v > 0);
}
function appendBytes(t, bytes) {
  appendVarint(t, bytes.length);
  for (const b of bytes) t.push(b);
}

function serializePrototype(p, opcodeMaps, keys) {
  const out = [];
  function write(c) {
    appendVarint(out, c.parameterCount);
    appendVarint(out, c.maxRegister);
    appendVarint(out, c.registerOffset);
    appendVarint(out, c.isVararg ? 1 : 0);
    appendVarint(out, c.upvalues.length);
    for (const d of c.upvalues) { appendVarint(out, d[0]); appendVarint(out, d[1]); }
    const fresh = c.freshRegs || [];
    appendVarint(out, fresh.length);
    for (const r of fresh) appendVarint(out, r);
    const vmKind = c.vmKind === 2 ? 2 : 1;
    const opcodeMap = vmKind === 2 ? opcodeMaps.ONYX : opcodeMaps.OPAL;
    appendVarint(out, vmKind);
    appendVarint(out, c.soa.opcodes.length);
    if (!Array.isArray(c.operandLayout) || c.operandLayout.length !== 4 ||
        new Set(c.operandLayout).size !== 4 || c.operandLayout.some(value => !Number.isInteger(value) || value < 1 || value > 4)) {
      vmInvariantFailure();
    }
    const operandLayout = c.operandLayout;
    for (const lane of operandLayout) appendVarint(out, lane);
    const layoutMix = (operandLayout[0] * 17 + operandLayout[1] * 31 + operandLayout[2] * 47 + operandLayout[3] * 61 + c.registerOffset * 3 + vmKind * 11) % 256;
    const flowGuards = [];
    let operandRoll = (keys.rollSeed * 29 + keys.operandKey * 17 + keys.flowKeyA * 13 + c.maxRegister * 7 + c.parameterCount * 19 + c.registerOffset * 3 + vmKind * 11 + layoutMix) % 256;
    for (let i = 0; i < c.soa.opcodes.length; i++) {
      const pos = i + 1;
      const opcode = opcodeMap[c.soa.opcodes[i]];
      const fieldA = c.soa.regA[i];
      const fieldB = c.soa.regB[i];
      const fieldC = c.soa.regC[i];
      const fieldD = c.soa.regD[i];
      const fg = keys.flowGuard;
      const flowGuard = (
        opcode * fg.coefficients[0] +
        (fieldA % fg.modulus) * fg.coefficients[1] +
        (fieldB % fg.modulus) * fg.coefficients[2] +
        (fieldC % fg.modulus) * fg.coefficients[3] +
        (fieldD % fg.modulus) * fg.coefficients[4] +
        (pos % fg.modulus) * fg.coefficients[5] +
        keys.flowKeyA * fg.coefficients[6] +
        keys.flowKeyB * fg.coefficients[7]
      ) % fg.modulus;
      const opcodeKey = xorByte(keys.bytecodeKey, (
        pos * 53 + keys.operandKey * 7 + flowGuard + layoutMix
      ) % 256);
      const encodedOpcode = xorByte(opcode, opcodeKey);
      appendVarint(out, encodedOpcode);
      flowGuards.push(flowGuard);
      for (let fi = 0; fi < 4; fi++) {
        const logicalField = operandLayout[fi];
        const fieldValue = logicalField === 1 ? fieldA : logicalField === 2 ? fieldB : logicalField === 3 ? fieldC : fieldD;
        const mask = xorByte(keys.bytecodeKey, (pos * 37 + keys.operandKey + (fi + 1) * 53 + pos * fi * 7 + operandRoll) % 256);
        const encodedField = xorInt(fieldValue, mask);
        appendVarint(out, encodedField);
        operandRoll = (operandRoll * 33 + (encodedField % 256) + encodedOpcode + (fi + 1) * 17 + pos) % 256;
      }
    }
    appendVarint(out, c.constants.length);
    for (let ci = 0; ci < c.constants.length; ci++) {
      const k = c.constants[ci];
      if (k.type === 'String') {
        appendVarint(out, 1);
        // k.value là byte-string từ lexer (char 0-255); đọc trực tiếp để tránh tạo mảng byte lớn.
        const len = k.value.length;
        let chunkCount = 1;
        if (len >= 24) chunkCount = randomInteger(3, Math.min(7, len));
        else if (len >= 8) chunkCount = randomInteger(2, Math.min(5, len));
        else if (len >= 4) chunkCount = randomInteger(2, Math.min(3, len));
        else if (len === 2 || len === 3) chunkCount = randomInteger(1, 2);
        const bounds = [];
        if (chunkCount === 1) bounds.push(len);
        else {
          const cuts = new Set();
          while (cuts.size < chunkCount - 1) cuts.add(randomInteger(1, len - 1));
          const sorted = Array.from(cuts).sort((x, y) => x - y);
          let prevCut = 0;
          for (const c of sorted) { bounds.push(c - prevCut); prevCut = c; }
          bounds.push(len - prevCut);
        }
        appendVarint(out, bounds.length);
        let bi = 0;
        for (const blen of bounds) {
          appendVarint(out, blen);
          for (let z = 0; z < blen; z++, bi++) {
            const byte = k.value.charCodeAt(bi);
            if (byte > 255) throw new LuaToolError('Hằng số chuỗi chứa ký tự không hợp lệ.', 1, 1);
            out.push(encodeConstantByte(byte, keys, ci + 1, bi + 1));
          }
        }
      } else if (k.type === 'Number') {
        appendVarint(out, 2);
        appendBytes(out, stringToUtf8Bytes(k.text || (Object.is(k.value, -0) ? '-0.0' : String(k.value))).map((b, bi) => encodeConstantByte(b, keys, ci + 1, bi + 1)));
      } else if (k.type === 'Boolean') {
        appendVarint(out, 3);
        appendVarint(out, encodeConstantByte(k.value ? 1 : 0, keys, ci + 1, 1));
      } else appendVarint(out, 0);
    }
    appendVarint(out, c.functions.length);
    for (const f of c.functions) write(f);
    appendVarint(out, flowGuards.length);
    for (const guard of flowGuards) appendVarint(out, guard);
  }
  write(p);
  return out;
}

function calculateHash(p, opcodeMaps, keys, h = 5381) {
  const M = keys.integrity.hashModulus;
  const add = v => {
    const n = ((v % M) + M) % M;
    h = (h * 33 + n) % M;
  };
  add(p.parameterCount);
  add(p.maxRegister);
  add(p.registerOffset);
  add(p.isVararg ? 1 : 0);
  const vmKind = p.vmKind === 2 ? 2 : 1;
  add(vmKind);
  for (const value of keys.flowGuard.table) add(value);
  for (const value of Object.values(keys.integrity)) add(value);
  const opcodeMap = vmKind === 2 ? opcodeMaps.ONYX : opcodeMaps.OPAL;
  if (!Array.isArray(p.operandLayout) || p.operandLayout.length !== 4 ||
      new Set(p.operandLayout).size !== 4 || p.operandLayout.some(value => !Number.isInteger(value) || value < 1 || value > 4)) {
    throw new Error('Prototype operand layout is missing or invalid.');
  }
  for (const lane of p.operandLayout) add(lane);
  const layoutMix = (p.operandLayout[0] * 17 + p.operandLayout[1] * 31 + p.operandLayout[2] * 47 + p.operandLayout[3] * 61 + p.registerOffset * 3 + vmKind * 11) % 256;
  for (const d of p.upvalues) { add(d[0]); add(d[1]); }
  const freshRegisters = [...(p.freshRegs || [])].sort((a, b) => a - b);
  add(freshRegisters.length);
  for (const r of freshRegisters) add(r);
  const fg = keys.flowGuard;
  for (let i = 0; i < p.soa.opcodes.length; i++) {
    const pos = i + 1;
    const opcode = opcodeMap[p.soa.opcodes[i]];
    const fieldA = p.soa.regA[i];
    const fieldB = p.soa.regB[i];
    const fieldC = p.soa.regC[i];
    const fieldD = p.soa.regD[i];
    const flowGuard = (
      opcode * fg.coefficients[0] +
      (fieldA % fg.modulus) * fg.coefficients[1] +
      (fieldB % fg.modulus) * fg.coefficients[2] +
      (fieldC % fg.modulus) * fg.coefficients[3] +
      (fieldD % fg.modulus) * fg.coefficients[4] +
      (pos % fg.modulus) * fg.coefficients[5] +
      keys.flowKeyA * fg.coefficients[6] +
      keys.flowKeyB * fg.coefficients[7]
    ) % fg.modulus;
    const opcodeKey = xorByte(keys.bytecodeKey, (
      pos * 53 + keys.operandKey * 7 + flowGuard + layoutMix
    ) % 256);
    const encodedOpcode = xorByte(opcode, opcodeKey);
    add(encodedOpcode);
    add(fieldA);
    add(fieldB);
    add(fieldC);
    add(fieldD);
  }
  for (let ci = 0; ci < p.constants.length; ci++) {
    const k = p.constants[ci];
    if (k.type === 'String') {
      add(1);
      for (let bi = 0; bi < k.value.length; bi++) {
        const byte = k.value.charCodeAt(bi);
        if (byte > 255) throw new LuaToolError('Hằng số chuỗi chứa ký tự không hợp lệ.', 1, 1);
        add(encodeConstantByte(byte, keys, ci + 1, bi + 1));
      }
    } else if (k.type === 'Number') {
      add(2);
      const numericText = k.text || (Object.is(k.value, -0) ? '-0.0' : String(k.value));
      for (const byte of stringToUtf8Bytes(numericText)) add(byte);
    }
    else if (k.type === 'Boolean') { add(3); add(k.value ? 1 : 0); }
    else add(0);
  }
  for (const c of p.functions) h = calculateHash(c, opcodeMaps, keys, h);
  return h;
}

function calculatePayloadChecksum(bytes, keys) {
  const integrity = keys.integrity;
  const M1 = integrity.payloadModulusA;
  const M2 = integrity.payloadModulusB;
  let h1 = (keys.bytecodeKey * 257 + keys.operandKey * 17 + keys.payloadFirstKey * 31 + keys.payloadSecondKey) % M1;
  let h2 = (keys.firstKey * 4099 + keys.secondKey * 131 + keys.operandKey * 17 + keys.flowKeyA) % M2;
  for (let i = 0; i < bytes.length; i++) {
    const pos = i + 1;
    h1 = (h1 * integrity.payloadMultiplierA + bytes[i] + keys.firstKey + ((pos % 251) * keys.secondKey)) % M1;
    h2 = (h2 * integrity.payloadMultiplierB + (bytes[i] + 1) * ((pos % integrity.payloadPositionModulus) + 1) + keys.flowKeyB + ((pos % 251) * keys.payloadSecondKey)) % M2;
  }
  return [h1, h2];
}
// ============================================================
// VM GENERATOR v2
// Runtime 3 lớp IIFE: L0 (canary + puzzle -> seeds) -> L1 (ARX,
// capsule -> 9 key) -> L2 (payload loader + guards + VM).
// Mọi phép tính integrity dùng float-anchor (.0) để chạy giống nhau
// trên Lua 5.1 / Luau / Lua 5.3 32-bit int / 64-bit / LuaJIT.
// ============================================================

export { constantByteMask, encodeConstantByte, createKeyCapsule, createFlowGuardParameters, createCanaryPuzzles, createIntegrityParameters, createDualOpcodeMaps, assignDualVmKinds, applyVmInstructionMutation, encodeNumberExpression, replaceLuaNumericLiteral, injectJunkCode, injectJunkPrototype, appendVarint, appendBytes, serializePrototype, calculateHash, calculatePayloadChecksum };
