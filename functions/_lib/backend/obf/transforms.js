// obf/transforms.js - prototype transforms, stack/poly VM variants and bytecode compiler
import { randomInteger, LuaToolError, raiseTokenError, formatFoldedLuaNumber, foldConstant } from './front-core.js';
import { OP_FIELD_MAP, VM_OPCODE_SET, VM_OPCODE_NAMES, VM_STACK_BASE, VM_POLYMORPHIC_BASE, VM_STACK_BY_BASE, VM_POLYMORPHIC_BY_BASE, SUPER_BINARY_IDS, vmInvariantFailure } from './vm-defs.js';

export function assignOperandLayouts(prototype) {
  const visit = current => {
    if (!current || typeof current !== 'object' || !Array.isArray(current.functions)) vmInvariantFailure();
    const lanes = [1, 2, 3, 4];
    for (let i = lanes.length - 1; i > 0; i--) {
      const j = randomInteger(0, i);
      [lanes[i], lanes[j]] = [lanes[j], lanes[i]];
    }
    current.operandLayout = lanes;
    for (const child of current.functions) visit(child);
  };
  visit(prototype);
  return prototype;
}

export function validatePrototypeTree(prototype) {
  const active = new WeakSet();
  const visited = new WeakSet();
  const registerKeys = { a: 'regA', b: 'regB', c: 'regC', d: 'regD' };

  const visit = (current, parent, depth) => {
    if (!current || typeof current !== 'object' || Array.isArray(current) ||
        depth > 256 || active.has(current) || visited.has(current)) vmInvariantFailure();

    active.add(current);
    const maxRegister = current.maxRegister;
    const instructionCount = current.soa?.opcodes?.length;

    if (!current.soa || typeof current.soa !== 'object' || Array.isArray(current.soa) ||
        !Number.isSafeInteger(current.parameterCount) || current.parameterCount < 0 ||
        !Number.isSafeInteger(maxRegister) || maxRegister < 0 ||
        !Number.isSafeInteger(current.registerOffset) || current.registerOffset < 0 ||
        current.registerOffset > maxRegister ||
        current.parameterCount > maxRegister ||
        typeof current.isVararg !== 'boolean' ||
        ![1, 2].includes(current.vmKind) ||
        !Array.isArray(current.upvalues) ||
        !Array.isArray(current.constants) ||
        !Array.isArray(current.functions) ||
        !Array.isArray(current.freshRegs) ||
        !Array.isArray(current.operandLayout) ||
        current.operandLayout.length !== 4 ||
        new Set(current.operandLayout).size !== 4 ||
        current.operandLayout.some(value => !Number.isInteger(value) || value < 1 || value > 4) ||
        !Number.isSafeInteger(instructionCount)) vmInvariantFailure();

    const soaKeys = ['opcodes', 'regA', 'regB', 'regC', 'regD'];
    for (const key of soaKeys) {
      if (!Array.isArray(current.soa[key]) || current.soa[key].length !== instructionCount) {
        vmInvariantFailure();
      }
    }

    for (const register of current.freshRegs) {
      if (!Number.isSafeInteger(register) || register < 1 || register > maxRegister) vmInvariantFailure();
    }

    for (const descriptor of current.upvalues) {
      if (!Array.isArray(descriptor) || descriptor.length !== 2 ||
          ![0, 1].includes(descriptor[0]) ||
          !Number.isSafeInteger(descriptor[1]) || descriptor[1] < 1) vmInvariantFailure();
      if (!parent) vmInvariantFailure();
      if (descriptor[0] === 0 && descriptor[1] > parent.maxRegister) vmInvariantFailure();
      if (descriptor[0] === 1 && descriptor[1] > parent.upvalues.length) vmInvariantFailure();
    }

    for (const constant of current.constants) {
      if (!constant || typeof constant !== 'object') vmInvariantFailure();
      if (constant.type === 'String') {
        if (typeof constant.value !== 'string') vmInvariantFailure();
        for (let i = 0; i < constant.value.length; i++) {
          if (constant.value.charCodeAt(i) > 255) vmInvariantFailure();
        }
      } else if (constant.type === 'Number') {
        if (typeof constant.value !== 'number' || !Number.isFinite(constant.value)) vmInvariantFailure();
      } else if (constant.type === 'Boolean') {
        if (typeof constant.value !== 'boolean') vmInvariantFailure();
      } else {
        vmInvariantFailure();
      }
    }

    const jumpFields = {
      JMP: 'regA',
      JMPIF: 'regB',
      JMPIFNOT: 'regB',
      FORLOOP: 'regD',
      TFORLOOP: 'regC'
    };

    for (let index = 0; index < instructionCount; index++) {
      const opcode = current.soa.opcodes[index];
      if (typeof opcode !== 'string' || !VM_OPCODE_SET.has(opcode)) vmInvariantFailure();

      for (const key of ['regA', 'regB', 'regC', 'regD']) {
        const value = current.soa[key][index];
        if (!Number.isSafeInteger(value) || value < 0) vmInvariantFailure();
      }

      for (const field of OP_FIELD_MAP[opcode] || []) {
        const value = current.soa[registerKeys[field]][index];
        if (value !== 0 && (value < 1 || value > maxRegister)) vmInvariantFailure();
      }

      const canonicalOpcode = VM_POLYMORPHIC_BASE[opcode] || opcode;
      if (canonicalOpcode === 'LOADK' || canonicalOpcode === 'GETGLOBAL' || canonicalOpcode === 'SETGLOBAL') {
        const constantIndex = current.soa.regB[index];
        if (constantIndex < 1 || constantIndex > current.constants.length) vmInvariantFailure();
        if (canonicalOpcode !== 'LOADK' && current.constants[constantIndex - 1]?.type !== 'String') {
          vmInvariantFailure();
        }
      }

      if (opcode === 'CLOSURE') {
        const childIndex = current.soa.regB[index];
        if (childIndex < 1 || childIndex > current.functions.length) vmInvariantFailure();
      }

      if (opcode === 'GETUPVAL' || opcode === 'SETUPVAL') {
        const upvalueIndex = current.soa.regB[index];
        if (upvalueIndex < 1 || upvalueIndex > current.upvalues.length) vmInvariantFailure();
      }

      const jumpField = jumpFields[opcode];
      if (jumpField) {
        const target = current.soa[jumpField][index];
        if (target < 1 || target > instructionCount + 1) vmInvariantFailure();
      }
    }

    for (const child of current.functions) visit(child, current, depth + 1);
    active.delete(current);
    visited.add(current);
  };

  visit(prototype, null, 0);
  return true;
}


export function randomizeConstantPool(prototype, chooseIndex = randomInteger) {
  const visited = new WeakSet();

  const visit = (current, depth) => {
    if (!current || typeof current !== 'object' || Array.isArray(current) ||
        depth > 256 || visited.has(current) ||
        !Array.isArray(current.constants) ||
        !Array.isArray(current.functions) ||
        !current.soa || !Array.isArray(current.soa.opcodes) ||
        !Array.isArray(current.soa.regB) ||
        current.soa.regB.length !== current.soa.opcodes.length) {
      vmInvariantFailure();
    }
    visited.add(current);

    const count = current.constants.length;
    const order = Array.from({ length: count }, (_, index) => index + 1);
    for (let i = order.length - 1; i > 0; i--) {
      const j = chooseIndex(0, i);
      if (!Number.isSafeInteger(j) || j < 0 || j > i) vmInvariantFailure();
      [order[i], order[j]] = [order[j], order[i]];
    }

    const remap = new Array(count + 1).fill(0);
    const shuffledConstants = new Array(count);
    for (let newIndex = 1; newIndex <= count; newIndex++) {
      const oldIndex = order[newIndex - 1];
      remap[oldIndex] = newIndex;
      shuffledConstants[newIndex - 1] = current.constants[oldIndex - 1];
    }

    for (let index = 0; index < current.soa.opcodes.length; index++) {
      const opcode = current.soa.opcodes[index];
      const canonicalOpcode = VM_POLYMORPHIC_BASE[opcode] || opcode;
      if (canonicalOpcode !== 'LOADK' && canonicalOpcode !== 'GETGLOBAL' && canonicalOpcode !== 'SETGLOBAL') {
        continue;
      }

      const oldIndex = current.soa.regB[index];
      if (!Number.isSafeInteger(oldIndex) || oldIndex < 1 || oldIndex > count) vmInvariantFailure();
      current.soa.regB[index] = remap[oldIndex];
    }

    current.constants = shuffledConstants;
    for (const child of current.functions) visit(child, depth + 1);
  };

  visit(prototype, 0);
  return prototype;
}

export function fuseSuperoperators(prototype) {
  const visit = p => {
    const soa=p.soa,n=soa.opcodes.length,jumpTargets=new Set();
    for(let i=0;i<n;i++){
      const name=soa.opcodes[i];
      const field=name==='JMP'?'regA':name==='JMPIF'||name==='JMPIFNOT'?'regB':name==='FORLOOP'?'regD':name==='TFORLOOP'?'regC':null;
      if(field){const target=soa[field][i];if(Number.isInteger(target)&&target>=1&&target<=n+1)jumpTargets.add(target);}
    }
    const out={opcodes:[],regA:[],regB:[],regC:[],regD:[]},oldToNew=new Array(n+2);
    for(let i=0;i<n;){
      const name=soa.opcodes[i],id=SUPER_BINARY_IDS[name];
      const next=soa.opcodes[i+1],target=soa.regA[i+1],source=soa.regB[i+1];
      const canFuse=i+1<n&&id!==undefined&&next==='MOVE'&&source===soa.regA[i]&&
        !jumpTargets.has(i+2)&&!(i>0&&(soa.opcodes[i-1]==='TEST'||soa.opcodes[i-1]==='TESTSET'));
      if(canFuse&&Number.isInteger(target)&&target>=1&&target<=p.maxRegister){
        oldToNew[i+1]=out.opcodes.length+1;oldToNew[i+2]=out.opcodes.length+2;
        out.opcodes.push('SUPER_MOVE');out.regA.push(soa.regA[i]);out.regB.push(soa.regB[i]);out.regC.push(soa.regC[i]);out.regD.push(id+target*32);
        i+=2;continue;
      }
      oldToNew[i+1]=out.opcodes.length+1;
      out.opcodes.push(name);out.regA.push(soa.regA[i]);out.regB.push(soa.regB[i]);out.regC.push(soa.regC[i]);out.regD.push(soa.regD[i]);i++;
    }
    oldToNew[n+1]=out.opcodes.length+1;
    if(out.opcodes.length!==n){
      for(let i=0;i<out.opcodes.length;i++){
        const name=out.opcodes[i];
        const field=name==='JMP'?'regA':name==='JMPIF'||name==='JMPIFNOT'?'regB':name==='FORLOOP'?'regD':name==='TFORLOOP'?'regC':null;
        if(!field)continue;
        const oldTarget=out[field][i];
        if(!Number.isInteger(oldTarget)||oldTarget<1||oldTarget>n+1)throw new LuaToolError('Superoperator jump target không hợp lệ.',1,1);
        out[field][i]=oldToNew[oldTarget];
      }
      p.soa=out;
    }
    for(const child of p.functions||[])visit(child);
  };
  visit(prototype);
  return prototype;
}

export class LuaBytecodeCompiler {
  constructor(parent = null, functionNode = null, dialect = 'lua51') {
    this.parent = parent;
    this.functionNode = functionNode;
    this.dialect = dialect;
    this.locals = [];
    this.scopeDepth = 0;
    this.nextRegister = 1;
    this.code = [];
    this.constants = [];
    this.constantMap = new Map();
    this.functions = [];
    this.upvalues = [];
    this.upvalueMap = new Map();
    this.upvalueConstNames = new Set();
    this.loopStack = [];
    this.freshRegs = new Set();
    this.parameterCount = functionNode ? functionNode.parameters.length : 0;
    this.isVararg = functionNode ? !!functionNode.isVararg : false;
  }
  alloc() { const r = this.nextRegister; this.nextRegister += 1; return r; }
  allocBlock(n) { const f = this.nextRegister; this.nextRegister += n; return f; }
  emit(name, a = 0, b = 0, c = 0, d = 0) { this.code.push({ name, a, b, c, d }); return this.code.length; }
  patch(idx, field, val) { this.code[idx - 1][field] = val; }
  addConstant(type, value, numText = null) {
    const keyValue = type === 'Number' && Object.is(value, -0) ? '-0' : (type === 'String' ? value : String(value));
    const key = type + ':' + keyValue + (type === 'Number' && numText ? '#' + numText : '');
    if (this.constantMap.has(key)) return this.constantMap.get(key);
    const i = this.constants.length + 1;
    // FIX nhỏ cho Lua 5.3+: giữ nguyên định dạng thập phân của literal nguồn
    // (vd 3.0 phải còn là float thay vì integer 3 sau khi decode bằng tonumber)
    this.constants.push(type === 'Number' && numText ? { type, value, text: numText } : { type, value });
    this.constantMap.set(key, i);
    return i;
  }
  beginScope() { this.scopeDepth += 1; }
  endScope() {
    while (this.locals.length && this.locals[this.locals.length - 1].depth === this.scopeDepth) this.locals.pop();
    this.scopeDepth -= 1;
  }
  declareLocal(name) {
    const r = this.alloc();
    // FIX closure-in-loop: KHÔNG đánh dấu freshRegs ở đây nữa. Local trong thân
    // loop sẽ được cấp BOX MỚI mỗi vòng qua lệnh NEWBOX (emitted ở compileStmt),
    // và closure luôn CHIA SẺ box hiện hành — đúng semantics per-iteration của Lua
    // mà không phá việc chia sẻ state giữa các closure cùng một vòng lặp.
    this.locals.push({ name, register: r, depth: this.scopeDepth });
    return r;
  }
  resolveName(name) {
    for (let i = this.locals.length - 1; i >= 0; i--) {
      if (this.locals[i].name === name) return { type: 'local', register: this.locals[i].register, isConst: !!this.locals[i].isConst };
    }
    if (this.upvalueMap.has(name)) return { type: 'upvalue', index: this.upvalueMap.get(name), isConst: this.upvalueConstNames.has(name) };
    if (this.parent) {
      const ps = this.parent.resolveName(name);
      if (ps.type === 'local' || ps.type === 'upvalue') {
        const i = this.upvalues.length + 1;
        this.upvalues.push(ps.type === 'local' ? [0, ps.register] : [1, ps.index]);
        this.upvalueMap.set(name, i);
        if (ps.isConst) this.upvalueConstNames.add(name);
        return { type: 'upvalue', index: i, isConst: !!ps.isConst };
      }
    }
    return { type: 'global', name };
  }
  compileChild(fn) {
    const c = new LuaBytecodeCompiler(this, fn, this.dialect);
    c.compileFunction();
    this.functions.push(c.prototype);
    return this.functions.length;
  }
  compileExpr(orig) {
    const node = foldConstant(orig);
    if (node.type === 'Paren') return this.compileExpr(node.value);
    if (['Number','String','Boolean'].includes(node.type)) {
      const r = this.alloc();
      const isHexFloat = node.type === 'Number' && typeof node.raw === 'string' &&
        /^0[xX](?:[0-9a-fA-F]+(?:\.[0-9a-fA-F]*)?|\.[0-9a-fA-F]+)[pP][+-]?\d+$/.test(node.raw);
      const rawText = node.type === 'Number' && node.raw
        ? (isHexFloat ? formatFoldedLuaNumber(node.value, true) :
          (/^(?:[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|0[xX][0-9a-fA-F]+)$/i.test(node.raw)
            ? node.raw
            : null))
        : null;
      this.emit('LOADK', r, this.addConstant(node.type, node.value, rawText));
      return r;
    }
    if (node.type === 'Nil') { const r = this.alloc(); this.emit('LOADNIL', r); return r; }
    if (node.type === 'Identifier') {
      const s = this.resolveName(node.name);
      if (s.type === 'local') return s.register;
      const r = this.alloc();
      if (s.type === 'upvalue') this.emit('GETUPVAL', r, s.index);
      else this.emit('GETGLOBAL', r, this.addConstant('String', s.name));
      return r;
    }
    if (node.type === 'Member') {
      const o = this.compileExpr(node.object);
      const k = this.alloc();
      this.emit('LOADK', k, this.addConstant('String', node.key));
      const r = this.alloc();
      this.emit('GETTABLE', r, o, k);
      return r;
    }
    if (node.type === 'Index') {
      const o = this.compileExpr(node.object);
      const k = this.compileExpr(node.key);
      const r = this.alloc();
      this.emit('GETTABLE', r, o, k);
      return r;
    }
    if (node.type === 'Unary') {
      const v = this.compileExpr(node.value);
      const r = this.alloc();
      const m = { '-':'UNM', '#':'LEN', 'not':'NOT', '~':'BNOT' };
      this.emit(m[node.operator], r, v);
      return r;
    }
    if (node.type === 'Binary') return this.compileBinary(node);
    if (node.type === 'InterpolatedString') {
      if (!node.parts.length) {
        const empty = this.alloc();
        this.emit('LOADK', empty, this.addConstant('String', ''));
        return empty;
      }
      const values = [];
      for (const part of node.parts) {
        const value = this.compileExpr(part);
        if (part.type === 'String') values.push(value);
        else {
          const text = this.alloc();
          this.emit('TOSTRING', text, value);
          values.push(text);
        }
      }
      let result = values[0];
      for (let i = 1; i < values.length; i++) {
        const joined = this.alloc();
        this.emit('CONCAT', joined, result, values[i]);
        result = joined;
      }
      return result;
    }
    if (node.type === 'IfExpression') {
      const result = this.alloc();
      const endJumps = [];
      for (const branch of node.branches) {
        const condition = this.compileExpr(branch.condition);
        const skip = this.emit('JMPIFNOT', condition, 0);
        const value = this.compileExpr(branch.value);
        this.emit('MOVE', result, value);
        endJumps.push(this.emit('JMP', 0));
        this.patch(skip, 'b', this.code.length + 1);
      }
      const fallback = this.compileExpr(node.otherwise);
      this.emit('MOVE', result, fallback);
      const end = this.code.length + 1;
      endJumps.forEach(index => this.patch(index, 'a', end));
      return result;
    }
    if (node.type === 'Call' || node.type === 'MethodCall') return this.compileCall(node, 1);
    if (node.type === 'Function') {
      const fi = this.compileChild(node);
      const r = this.alloc();
      this.emit('CLOSURE', r, fi);
      return r;
    }
    if (node.type === 'Table') {
      const tableRegister = this.alloc();
      this.emit('NEWTABLE', tableRegister);
      let arrayIndex = 1;

      for (let i = 0; i < node.fields.length; i++) {
        const field = node.fields[i];
        const isLast = i === node.fields.length - 1;
        const expands =
          isLast &&
          !field.key &&
          (field.value.type === 'Call' ||
           field.value.type === 'MethodCall' ||
           field.value.type === 'Vararg');

        if (expands) {
          let valuesRegister;
          if (field.value.type === 'Vararg') {
            valuesRegister = this.alloc();
            this.emit('VARARGTABLE', valuesRegister);
          } else {
            valuesRegister = this.compileCall(field.value, 65535);
          }
          this.emit('SETLIST', tableRegister, arrayIndex, valuesRegister);
          continue;
        }

        let keyRegister;
        if (field.key) {
          keyRegister = this.compileExpr(field.key);
        } else {
          keyRegister = this.alloc();
          this.emit(
            'LOADK',
            keyRegister,
            this.addConstant('Number', arrayIndex)
          );
          arrayIndex++;
        }

        const valueRegister = this.compileExpr(field.value);
        this.emit('SETTABLE', tableRegister, keyRegister, valueRegister);
      }

      return tableRegister;
    }
    if (node.type === 'Vararg') {
      const r = this.alloc();
      this.emit('VARARG', r, 1);
      return r;
    }
    throw new LuaToolError('Expression chưa hỗ trợ: ' + node.type, node.token?.line, node.token?.col);
  }
  compileBinary(node) {
    const l = this.compileExpr(node.left);
    const res = this.alloc();
    if (node.operator === 'and' || node.operator === 'or') {
      this.emit('MOVE', res, l);
      const j = node.operator === 'and' ? this.emit('JMPIFNOT', res, 0) : this.emit('JMPIF', res, 0);
      const r = this.compileExpr(node.right);
      this.emit('MOVE', res, r);
      this.patch(j, 'b', this.code.length + 1);
      return res;
    }
    const r = this.compileExpr(node.right);
    const m = {
      '+':'ADD','-':'SUB','*':'MUL','/':'DIV','//':'IDIV','%':'MOD','^':'POW','..':'CONCAT',
      '==':'EQ','~=':'NEQ','<':'LT','<=':'LE','>':'GT','>=':'GE',
      '&':'BAND','|':'BOR','~':'BXOR','<<':'SHL','>>':'SHR'
    };
    this.emit(m[node.operator], res, l, r);
    return res;
  }
  compileExpressionList(expressions, wantedCount) {
    const results = [];

    for (let i = 0; i < expressions.length; i++) {
      const expression = expressions[i];
      const isLast = i === expressions.length - 1;
      const remaining = Math.max(0, wantedCount - results.length);

      if (
        isLast &&
        (expression.type === 'Call' || expression.type === 'MethodCall')
      ) {
        const base = this.compileCall(expression, remaining);
        for (let j = 0; j < remaining; j++) results.push(base + j);
      } else if (isLast && expression.type === 'Vararg' && remaining > 1) {
        const base = this.allocBlock(remaining);
        this.emit('VARARG', base, remaining);
        for (let j = 0; j < remaining; j++) results.push(base + j);
      } else {
        const register = this.compileExpr(expression);
        if (results.length < wantedCount) results.push(register);
      }
    }

    return results;
  }

  // Biến thể ghi THẲNG vào dãy targets đã đặt trước (dùng cho Local/Assignment)
  compileExpressionListInto(expressions, wantedCount, targets) {
    const n = expressions.length;
    for (let i = 0; i < n; i++) {
      const expression = expressions[i];
      const isLast = i === n - 1;
      const remaining = Math.max(0, wantedCount - i);
      // FIX tương thích: giá trị vượt quá số đích (vd `local a = 1, 2` hay
      // `a = f(), g()`) phải vẫn được ĐÁNH GIÁ (side effect) nhưng bỏ qua ghi.
      const inRange = i < wantedCount;
      if (isLast && (expression.type === 'Call' || expression.type === 'MethodCall')) {
        if (inRange) this.compileCall(expression, remaining, targets[i]);
        else this.compileCall(expression, 0);
      } else if (isLast && expression.type === 'Vararg' && remaining > 1 && inRange) {
        this.emit('VARARG', targets[i], remaining);
      } else {
        const register = this.compileExpr(expression);
        if (inRange) this.emit('MOVE', targets[i], register);
      }
    }
    let filledThrough = n - 1;
    if (n > 0) {
      const last = expressions[n - 1];
      if (last.type === 'Call' || last.type === 'MethodCall' || last.type === 'Vararg') filledThrough = wantedCount - 1;
    }
    return filledThrough;
  }

  compileCall(node, wants, targetBase = null) {
    const lastIndex = node.argumentsList.length - 1;
    const lastArgument = node.argumentsList[lastIndex];
    const expandsTail = !!lastArgument && (
      lastArgument.type === 'Vararg' ||
      lastArgument.type === 'Call' ||
      lastArgument.type === 'MethodCall'
    );

    let first;
    let argumentOffset;
    let totalArguments;

    if (node.type === 'MethodCall') {
      const objectRegister = this.compileExpr(node.object);
      const methodRegister = this.alloc();
      this.emit(
        'LOADK',
        methodRegister,
        this.addConstant('String', node.method)
      );

      totalArguments = node.argumentsList.length + 1;
      // targetBase: ghi kết quả thẳng vào dãy register đã đặt trước (không MOVE)
      first = targetBase !== null && targetBase !== undefined ? targetBase : this.allocBlock(totalArguments + 1);
      this.emit('SELF', first, objectRegister, methodRegister);
      argumentOffset = 2;
    } else {
      const functionRegister = this.compileExpr(node.callee);
      totalArguments = node.argumentsList.length;
      first = targetBase !== null && targetBase !== undefined ? targetBase : this.allocBlock(totalArguments + 1);
      this.emit('MOVE', first, functionRegister);
      argumentOffset = 1;
    }

    // FIX nghiêm trọng: khi targetBase nằm dưới nextRegister (Local/Assignment chỉ
    // đặt trước số register của đích, ít hơn tổng slot của lời gọi, vd
    // `local t = f("str", 12, ...)`), temp register cấp phát cho đối số sau đó
    // sẽ TRÙNG slot đối số chưa ghi xong → tham số bị ghi đè lệch (menu mất
    // chức năng). Phải đặt trước toàn bộ dãy slot của lời gọi trước khi compile đối số.
    const wantedResults = wants === 65535 ? 1 : (Number(wants) || 0);
    const endNeeded = first + Math.max(totalArguments + 1, wantedResults);
    if (endNeeded > this.nextRegister) this.nextRegister = endNeeded;

    for (let i = 0; i < node.argumentsList.length; i++) {
      const argument = node.argumentsList[i];
      let argumentRegister;

      if (expandsTail && i === lastIndex) {
        if (argument.type === 'Vararg') {
          argumentRegister = this.alloc();
          this.emit('VARARGTABLE', argumentRegister);
        } else {
          argumentRegister = this.compileCall(argument, 65535);
        }
      } else {
        argumentRegister = this.compileExpr(argument);
      }

      this.emit(
        'MOVE',
        first + argumentOffset + i,
        argumentRegister
      );
    }

    this.emit(
      expandsTail ? 'CALLVAR' : 'CALL',
      first,
      totalArguments + 1,
      Number(wants) || 0
    );

    return first;
  }
  compileLValue(target) {
    if (target.type === 'Identifier') {
      const storage = this.resolveName(target.name);
      if (storage.isConst) raiseTokenError(target.token || { line: 1, col: 1 }, 'Không thể gán lại biến <const>.');
      return { kind: 'name', storage };
    }
    if (target.type === 'Member') {
      const o = this.compileExpr(target.object);
      const k = this.alloc();
      this.emit('LOADK', k, this.addConstant('String', target.key));
      return { kind: 'table', objectRegister: o, keyRegister: k };
    }
    if (target.type === 'Index') {
      const o = this.compileExpr(target.object);
      const k = this.compileExpr(target.key);
      return { kind: 'table', objectRegister: o, keyRegister: k };
    }
    raiseTokenError(target.token || { line: 1, col: 1 }, 'Lvalue không hợp lệ.');
  }
  readLValue(target) {
    if (target.kind === 'table') {
      const register = this.alloc();
      this.emit(
        'GETTABLE',
        register,
        target.objectRegister,
        target.keyRegister
      );
      return register;
    }

    if (target.storage.type === 'local') {
      return target.storage.register;
    }

    const register = this.alloc();
    if (target.storage.type === 'upvalue') {
      this.emit('GETUPVAL', register, target.storage.index);
    } else {
      this.emit(
        'GETGLOBAL',
        register,
        this.addConstant('String', target.storage.name)
      );
    }
    return register;
  }
  assignLValue(t, v) {
    if (t.kind === 'table') { this.emit('SETTABLE', t.objectRegister, t.keyRegister, v); return; }
    if (t.storage.type === 'local') this.emit('MOVE', t.storage.register, v);
    else if (t.storage.type === 'upvalue') this.emit('SETUPVAL', v, t.storage.index);
    else this.emit('SETGLOBAL', v, this.addConstant('String', t.storage.name));
  }
  compileStmt(s) {
    if (s.type === 'Nop') return;
    if (s.type === 'Local') {
      // FIX nghiêm trọng của bản cũ: đặt trước register local TRƯỚC, rồi ghi kết
      // quả call/vararg THẲNG vào dãy register đó (kiểu Lua thật) — tránh MOVE
      // ghi đè kết quả thứ 2+ trước khi local kế tiếp kịp đọc.
      const lrs = s.names.map(() => {
        const r = this.alloc();
        return r;
      });
      // FIX closure-in-loop: local khai báo trong thân vòng lặp phải có BOX MỚI
      // mỗi vòng lặp (per-iteration cell của Lua thật) để closure chụp đúng cell
      // của vòng hiện tại mà vẫn chia sẻ được giữa các closure trong cùng vòng.
      if (this.loopStack.length > 0) {
        for (const r of lrs) this.emit('NEWBOX', r);
      }
      const filledThrough = this.compileExpressionListInto(s.values || [], s.names.length, lrs);
      for (let i = 0; i < s.names.length; i++) {
        this.locals.push({
          name: s.names[i],
          register: lrs[i],
          depth: this.scopeDepth,
          isConst: !!(s.attributes && s.attributes[i] === 'const')
        });
        if (i > filledThrough) this.emit('LOADNIL', lrs[i]);
      }
      return;
    }
    if (s.type === 'LocalFunction') {
      const r = this.declareLocal(s.name);
      if (s.isConst && this.locals.length > 0) this.locals[this.locals.length - 1].isConst = true;
      if (this.loopStack.length > 0) this.emit('NEWBOX', r);
      this.emit('LOADNIL', r);
      const fi = this.compileChild(s.functionNode);
      this.emit('CLOSURE', r, fi);
      return;
    }
    if (s.type === 'FunctionDeclaration') {
      const t = this.compileLValue(s.target);
      const fi = this.compileChild(s.functionNode);
      const fr = this.alloc();
      this.emit('CLOSURE', fr, fi);
      this.assignLValue(t, fr);
      return;
    }
    if (s.type === 'Assignment') {
      const ts = s.targets.map(t => this.compileLValue(t));
      const staged = this.allocBlock(ts.length);
      const filledThrough = this.compileExpressionListInto(s.values || [], ts.length, Array.from({ length: ts.length }, (_, i) => staged + i));
      for (let i = 0; i < ts.length; i++) {
        if (i > filledThrough) this.emit('LOADNIL', staged + i);
      }
      for (let i = 0; i < ts.length; i++) this.assignLValue(ts[i], staged + i);
      return;
    }
    if (s.type === 'CompoundAssignment') {
      const target = this.compileLValue(s.target);
      const leftRegister = this.readLValue(target);
      const rightRegister = this.compileExpr(s.value);
      const resultRegister = this.alloc();
      const operationMap = {
        '+': 'ADD',
        '-': 'SUB',
        '*': 'MUL',
        '/': 'DIV',
        '//': 'IDIV',
        '%': 'MOD',
        '^': 'POW',
        '..': 'CONCAT'
      };
      const opcode = operationMap[s.operator];
      if (!opcode) {
        raiseTokenError(s.token, 'Toán tử gán chưa được hỗ trợ.');
      }
      this.emit(opcode, resultRegister, leftRegister, rightRegister);
      this.assignLValue(target, resultRegister);
      return;
    }
    if (s.type === 'CallStatement') { this.compileCall(s.expression, false); return; }
    if (s.type === 'Return') {
      const last = s.values[s.values.length - 1];
      const expandsVararg = !!last && last.type === 'Vararg';
      const expandsCall = !!last && (last.type === 'Call' || last.type === 'MethodCall');
      if (expandsVararg) {
        const fixed = s.values.slice(0, -1).map(v => this.compileExpr(v));
        const base = this.allocBlock(Math.max(1, fixed.length));
        fixed.forEach((r, i) => this.emit('MOVE', base + i, r));
        this.emit('RETURNVAR', base, fixed.length);
      } else if (expandsCall) {
        const fixed = s.values.slice(0, -1).map(v => this.compileExpr(v));
        const base = this.allocBlock(Math.max(1, fixed.length));
        fixed.forEach((r, i) => this.emit('MOVE', base + i, r));
        const tail = this.compileCall(last, 65535);
        this.emit('RETURNMULTI', base, fixed.length, tail);
      } else {
        const vs = s.values.map(v => this.compileExpr(v));
        if (!vs.length) this.emit('RETURN', 0, 0);
        else {
          const f = this.allocBlock(vs.length);
          vs.forEach((r, i) => this.emit('MOVE', f + i, r));
          this.emit('RETURN', f, vs.length);
        }
      }
      return;
    }
    if (s.type === 'If') {
      const ends = [];
      for (const b of s.branches) {
        const c = this.compileExpr(b.condition);
        const fj = this.emit('JMPIFNOT', c, 0);
        this.compileBlock(b.body);
        ends.push(this.emit('JMP', 0));
        this.patch(fj, 'b', this.code.length + 1);
      }
      if (s.otherwise) this.compileBlock(s.otherwise);
      const et = this.code.length + 1;
      ends.forEach(i => this.patch(i, 'a', et));
      return;
    }
    if (s.type === 'While') {
      const ls = this.code.length + 1;
      const ctx = { breaks: [], continues: [] };
      const c = this.compileExpr(s.condition);
      const ej = this.emit('JMPIFNOT', c, 0);
      this.loopStack.push(ctx);
      this.compileBlock(s.body);
      this.emit('JMP', ls);
      const et = this.code.length + 1;
      this.patch(ej, 'b', et);
      ctx.breaks.forEach(i => this.patch(i, 'a', et));
      ctx.continues.forEach(i => this.patch(i, 'a', ls));
      this.loopStack.pop();
      return;
    }
    if (s.type === 'Repeat') {
      const loopStart = this.code.length + 1;
      const context = { breaks: [], continues: [] };
      this.loopStack.push(context);
      this.beginScope();

      for (const statement of s.body) {
        this.compileStmt(statement);
      }

      const conditionStart = this.code.length + 1;
      const conditionRegister = this.compileExpr(s.condition);
      const jumpIfTrue = this.emit('JMPIF', conditionRegister, 0);
      this.emit('JMP', loopStart);

      const loopEnd = this.code.length + 1;
      this.patch(jumpIfTrue, 'b', loopEnd);
      context.breaks.forEach(index => this.patch(index, 'a', loopEnd));
      context.continues.forEach(index => this.patch(index, 'a', conditionStart));

      this.loopStack.pop();
      this.endScope();
      return;
    }
    if (s.type === 'NumericFor') {
      const init = this.compileExpr(s.initial);
      const lim = this.compileExpr(s.limit);
      const st = this.compileExpr(s.step);
      this.beginScope();
      const ctrl = this.declareLocal(s.name);
      this.freshRegs.add(ctrl); // biến điều khiển lặp lại mỗi vòng → fresh capture
      this.emit('MOVE', ctrl, init);
      this.emit('FORPREP', ctrl, lim, st);
      const loopIns = this.emit('FORLOOP', ctrl, lim, st, 0);
      const ej = this.emit('JMP', 0);
      const bs = this.code.length + 1;
      this.patch(loopIns, 'd', bs);
      const ctx = { breaks: [], continues: [] };
      this.loopStack.push(ctx);
      this.compileBlock(s.body);
      this.emit('JMP', loopIns);
      const et = this.code.length + 1;
      this.patch(ej, 'a', et);
      ctx.breaks.forEach(i => this.patch(i, 'a', et));
      ctx.continues.forEach(i => this.patch(i, 'a', loopIns));
      this.loopStack.pop();
      this.endScope();
      return;
    }
    if (s.type === 'GenericFor') {
      const base = this.allocBlock(3 + s.names.length + 1);
      const irs = this.compileExpressionList(s.iterators, 3);
      for (let i = 0; i < 3; i++) {
        if (i < irs.length) this.emit('MOVE', base + i, irs[i]);
        else this.emit('LOADNIL', base + i);
      }
      this.emit('GENFORPREP', base);
      const sj = this.emit('JMP', 0);
      const bs = this.code.length + 1;
      this.beginScope();
      for (let i = 0; i < s.names.length; i++) {
        const reg = base + 3 + i;
        this.locals.push({ name: s.names[i], register: reg, depth: this.scopeDepth });
        if (reg >= this.nextRegister) this.nextRegister = reg + 1;
        this.freshRegs.add(reg); // biến điều khiển generic-for → fresh capture
      }
      const ctx = { breaks: [], continues: [] };
      this.loopStack.push(ctx);
      for (const st of s.body) this.compileStmt(st);
      const ti = this.emit('TFORLOOP', base, s.names.length, bs);
      this.patch(sj, 'a', ti);
      const et = this.code.length + 1;
      ctx.breaks.forEach(i => this.patch(i, 'a', et));
      ctx.continues.forEach(i => this.patch(i, 'a', ti));
      this.loopStack.pop();
      this.endScope();
      return;
    }
    if (s.type === 'Do') { this.compileBlock(s.body); return; }
    if (s.type === 'Break') {
      if (!this.loopStack.length) raiseTokenError(s.token, 'break ngoài loop.');
      this.loopStack[this.loopStack.length - 1].breaks.push(this.emit('JMP', 0));
      return;
    }
    if (s.type === 'Continue') {
      if (!this.loopStack.length) raiseTokenError(s.token, 'continue ngoài loop.');
      this.loopStack[this.loopStack.length - 1].continues.push(this.emit('JMP', 0));
      return;
    }
    throw new LuaToolError('Statement chưa hỗ trợ: ' + s.type, s.token?.line, s.token?.col);
  }
  compileBlock(stmts) {
    this.beginScope();
    for (const s of stmts) this.compileStmt(s);
    this.endScope();
  }
  compileFunction() {
    if (this.functionNode) {
      for (const p of this.functionNode.parameters) this.declareLocal(p);
      this.beginScope();
      if (this.functionNode.namedVararg) {
        const namedRegister = this.declareLocal(this.functionNode.namedVararg);
        this.locals[this.locals.length - 1].isConst = true;
        this.emit('NEWTABLE', namedRegister);
        const varargRegister = this.alloc();
        this.emit('VARARGTABLE', varargRegister);
        this.emit('SETLIST', namedRegister, 1, varargRegister);
      }
      for (const s of this.functionNode.body) this.compileStmt(s);
      this.endScope();
    }
    if (!this.code.length || this.code[this.code.length - 1].name !== 'RETURN') this.emit('RETURN', 0, 0);
    const soa = { opcodes: [], regA: [], regB: [], regC: [], regD: [] };
    for (const ins of this.code) {
      soa.opcodes.push(ins.name);
      soa.regA.push(ins.a);
      soa.regB.push(ins.b);
      soa.regC.push(ins.c);
      soa.regD.push(ins.d);
    }
    this.prototype = {
      parameterCount: this.parameterCount,
      maxRegister: this.nextRegister - 1,
      upvalues: this.upvalues,
      constants: this.constants,
      functions: this.functions,
      isVararg: this.isVararg,
      registerOffset: 0,
      freshRegs: Array.from(this.freshRegs).sort((a, b) => a - b),
      soa
    };
    return this.prototype;
  }
}

function flattenControlFlowPrototype(p, pass = 1) {
  const soa = p.soa;
  const n = soa.opcodes.length;
  if (n < 8 || n > 120000) return false;
  if (soa.opcodes.some(name => name === 'TEST' || name === 'TESTSET' || name === 'TFORPREP')) return false;

  const leaders = new Set([1, n + 1]);
  const conditional = new Set(['JMPIF', 'JMPIFNOT', 'FORLOOP', 'TFORLOOP']);
  const terminal = new Set(['RETURN', 'RETURNVAR', 'RETURNMULTI', 'HALT']);
  const targetField = name => name === 'JMP' ? 'regA' :
    name === 'JMPIF' || name === 'JMPIFNOT' ? 'regB' :
    name === 'FORLOOP' ? 'regD' : name === 'TFORLOOP' ? 'regC' : null;

  for (let i = 0; i < n; i++) {
    const name = soa.opcodes[i];
    const field = targetField(name);
    if (field) {
      const target = soa[field][i];
      if (!Number.isInteger(target) || target < 1 || target > n + 1) return false;
      leaders.add(target);
    }
    if (conditional.has(name) || name === 'JMP' || terminal.has(name)) {
      if (i + 2 <= n) leaders.add(i + 2);
    }
  }

  const sorted = [...leaders].sort((a, b) => a - b);
  const blocks = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i], end = sorted[i + 1] - 1;
    if (start <= end && start <= n) blocks.push({ start, end });
  }
  if (blocks.length < 3) return false;

  const first = blocks[0];
  const rest = blocks.slice(1);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  const order = [first, ...rest];
  const oldToNew = new Map();
  const rebuilt = [];
  const pendingJumps = [];

  for (const block of order) {
    const startNew = rebuilt.length + 1;
    for (let oldPc = block.start; oldPc <= block.end; oldPc++) {
      oldToNew.set(oldPc, rebuilt.length + 1);
      rebuilt.push({
        name: soa.opcodes[oldPc - 1],
        a: soa.regA[oldPc - 1],
        b: soa.regB[oldPc - 1],
        c: soa.regC[oldPc - 1],
        d: soa.regD[oldPc - 1]
      });
    }
    const last = soa.opcodes[block.end - 1];
    if (!terminal.has(last) && last !== 'JMP') {
      const jumpIndex = rebuilt.length;
      rebuilt.push({ name: 'JMP', a: 0, b: 0, c: 0, d: 0 });
      pendingJumps.push({ index: jumpIndex, oldTarget: block.end + 1 });
    }
  }

  const endTarget = rebuilt.length + 1;
  oldToNew.set(n + 1, endTarget);
  const mapTarget = oldTarget => oldToNew.get(oldTarget) || endTarget;

  for (const ins of rebuilt) {
    if (ins.name === 'JMP') ins.a = ins.a;
  }
  for (const block of order) {
    for (let oldPc = block.start; oldPc <= block.end; oldPc++) {
      const newPc = oldToNew.get(oldPc);
      const ins = rebuilt[newPc - 1];
      if (ins.name === 'JMP') ins.a = mapTarget(soa.regA[oldPc - 1]);
      else if (ins.name === 'JMPIF' || ins.name === 'JMPIFNOT') ins.b = mapTarget(soa.regB[oldPc - 1]);
      else if (ins.name === 'FORLOOP') ins.d = mapTarget(soa.regD[oldPc - 1]);
      else if (ins.name === 'TFORLOOP') ins.c = mapTarget(soa.regC[oldPc - 1]);
    }
  }
  for (const pending of pendingJumps) rebuilt[pending.index].a = mapTarget(pending.oldTarget);

  p.soa = {
    opcodes: rebuilt.map(x => x.name),
    regA: rebuilt.map(x => x.a),
    regB: rebuilt.map(x => x.b),
    regC: rebuilt.map(x => x.c),
    regD: rebuilt.map(x => x.d)
  };
  p.cffPasses = (p.cffPasses || 0) + 1;
  return true;
}

export function flattenControlFlow(prototype, passes = 2) {
  let changed = false;
  for (let pass = 0; pass < passes; pass++) {
    const walk = p => {
      if (flattenControlFlowPrototype(p, pass + 1)) changed = true;
      for (const child of p.functions || []) walk(child);
    };
    walk(prototype);
  }
  return changed;
}

export function randomizeRegisterLayout(p) {
  const oldMax = p.maxRegister;
  const paramCount = Math.min(p.parameterCount || 0, oldMax);
  const off = randomInteger(17, 193);
  const parent = Array.from({ length: oldMax + 1 }, (_, i) => i);
  const find = x => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const join = (a, b) => {
    if (a < 1 || b < 1 || a > oldMax || b > oldMax) return;
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const joinRange = (start, length) => {
    if (!Number.isInteger(start) || !Number.isInteger(length) || start < 1 || length < 2) return;
    const end = Math.min(oldMax, start + length - 1);
    for (let r = start + 1; r <= end; r++) join(r - 1, r);
  };

  for (let i = 0; i < p.soa.opcodes.length; i++) {
    const name = p.soa.opcodes[i];
    const a = p.soa.regA[i] || 0;
    const b = p.soa.regB[i] || 0;
    const c = p.soa.regC[i] || 0;
    if (name === 'CALL' || name === 'CALLVAR') joinRange(a, Math.max(1, b, c === 65535 ? 1 : c));
    else if (name === 'RETURN' || name === 'RETURNVAR') joinRange(a, Math.max(1, b));
    else if (name === 'RETURNMULTI') joinRange(a, Math.max(1, b));
    else if (name === 'VARARG') joinRange(a, Math.max(1, b));
    else if (name === 'TFORLOOP') joinRange(a, 3 + Math.max(0, b));
    else if (name === 'SELF') joinRange(a, 2);
  }

  const groups = new Map();
  for (let r = 1; r <= oldMax; r++) {
    const root = find(r);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  }
  const blocks = Array.from(groups.values()).map(registers => ({
    start: registers[0],
    end: registers[registers.length - 1],
    size: registers.length,
    pinned: registers[0] <= paramCount
  }));
  const pinned = blocks.filter(b => b.pinned).sort((a, b) => a.start - b.start);
  const movable = blocks.filter(b => !b.pinned);
  const pinnedEnd = pinned.reduce((n, b) => Math.max(n, b.end), paramCount);
  for (let i = movable.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [movable[i], movable[j]] = [movable[j], movable[i]];
  }

  const map = new Array(oldMax + 1);
  for (let r = 1; r <= paramCount; r++) map[r] = r + off;
  for (const b of pinned) {
    for (let r = b.start; r <= b.end; r++) map[r] = r + off;
  }
  let next = pinnedEnd + off + 1;
  for (const b of movable) {
    for (let k = 0; k < b.size; k++) map[b.start + k] = next + k;
    next += b.size;
  }

  p.registerOffset = off;
  for (let i = 0; i < p.soa.opcodes.length; i++) {
    const fields = OP_FIELD_MAP[p.soa.opcodes[i]] || [];
    for (const f of fields) {
      const key = f === 'a' ? 'regA' : f === 'b' ? 'regB' : f === 'c' ? 'regC' : 'regD';
      const value = p.soa[key][i];
      if (value > 0) {
        if (!Number.isInteger(value) || value > oldMax || map[value] === undefined) {
          throw new LuaToolError('Register VM không hợp lệ khi xáo trộn.', 1, 1);
        }
        p.soa[key][i] = map[value];
      }
    }
  }
  p.maxRegister = oldMax + off;
  // Remap freshRegs theo bảng map (đã đổi số register sau xáo trộn)
  if (p.freshRegs && p.freshRegs.length) {
    p.freshRegs = p.freshRegs.map(r => map[r]).filter(v => v !== undefined);
  }
  for (const child of p.functions) {
    for (const d of child.upvalues) if (d[0] === 0) {
      if (!map[d[1]]) throw new LuaToolError('Upvalue register không hợp lệ.', 1, 1);
      d[1] = map[d[1]];
    }
    randomizeRegisterLayout(child);
  }
  return p;
}

// ============================================================
// ENCRYPTOR CORE v2 — ARX stream cipher + chained diffusion
// Toàn bộ toán học dùng float-anchor (số .0) để mọi build Lua
// (5.1 / 5.3-32bit / 5.3-64bit / Luau / LuaJIT) cho kết quả giống nhau.
// ============================================================

// Hằng số round của cipher ARX tự chế (định nghĩa 1 lần, nhúng dưới dạng DECIMAL
// để tương thích Lua 5.1 vốn không có literal 0x)
