// functions/_lib/obfuscator.js
// Tất cả logic obfuscate - ES module cho Cloudflare Workers runtime

// ============================================================
// UTILS
// ============================================================
function randomInteger(min, max) {
  const span = max - min + 1;
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    const range = 0x100000000;
    const limit = Math.floor(range / span) * span;
    const a = new Uint32Array(1);
    do { globalThis.crypto.getRandomValues(a); } while (a[0] >= limit);
    return min + (a[0] % span);
  }
  return min + Math.floor(Math.random() * span);
}

function xorByte(a, b) {
  let r = 0, bit = 1, x = a, y = b;
  for (let i = 0; i < 8; i++) {
    if ((x % 2) !== (y % 2)) r += bit;
    x = Math.floor(x / 2); y = Math.floor(y / 2); bit *= 2;
  }
  return r;
}

function xorInt(a, b) {
  let r = 0, bit = 1, x = a, y = b;
  while (x > 0 || y > 0) {
    if ((x % 2) !== (y % 2)) r += bit;
    x = Math.floor(x / 2); y = Math.floor(y / 2); bit *= 2;
    if (bit > 9007199254740992) break;
  }
  return r;
}

function stringToUtf8Bytes(s) {
  return Array.from(s, c => c.charCodeAt(0));
}

function unicodeTextToLuaByteString(s) {
  const b = new TextEncoder().encode(s);
  return Array.from(b, x => String.fromCharCode(x)).join('');
}

class LuaToolError extends Error {
  constructor(msg, line, col) {
    super(msg);
    this.name = 'LuaToolError';
    this.line = line || 1;
    this.column = col || 1;
  }
}

function raiseTokenError(tok, msg) {
  throw new LuaToolError(msg, tok.line, tok.col);
}

// ============================================================
// LEXER
// ============================================================
const LUA_KEYWORDS = new Set([
  'and','break','continue','do','else','elseif','end','false','for','function',
  'if','in','local','nil','not','or','repeat','return','then','true','until','while'
]);

const LUA_OPERATORS = [
  '...','//=','..=','+=','-=','*=','/=','%=','^=','//','..','==','~=','<=','>=',
  '<<','>>','::','->','+','-','*','/','%','^','#','<','>','=','(',')','{','}',
  '[',']',';',':',',','.','&','|','~','?','!'
];

function decodeQuotedLuaString(raw, token) {
  const quote = raw[0];
  let out = '', i = 1;
  while (i < raw.length - 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      if (ch === '\n' || ch === '\r') raiseTokenError(token, 'Newline trong chuỗi ngắn.');
      const cp = raw.codePointAt(i);
      out += unicodeTextToLuaByteString(String.fromCodePoint(cp));
      i += cp > 0xffff ? 2 : 1;
      continue;
    }
    i += 1;
    if (i >= raw.length - 1) raiseTokenError(token, 'Escape chưa hoàn chỉnh.');
    const esc = raw[i];
    const simple = { a:'\x07', b:'\b', f:'\f', n:'\n', r:'\r', t:'\t', v:'\x0b', '\\':'\\', '"':'"', "'":"'" };
    if (Object.prototype.hasOwnProperty.call(simple, esc)) {
      out += simple[esc]; i += 1;
    } else if (esc === 'z') {
      i += 1; while (i < raw.length - 1 && /\s/.test(raw[i])) i += 1;
    } else if (esc === 'x') {
      const h = raw.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(h)) raiseTokenError(token, 'Escape \\x không hợp lệ.');
      out += String.fromCharCode(parseInt(h, 16)); i += 3;
    } else if (esc === 'u' && raw[i + 1] === '{') {
      const end = raw.indexOf('}', i + 2);
      if (end < 0) raiseTokenError(token, 'Escape \\u{} chưa đóng.');
      const h = raw.slice(i + 2, end); const cp = parseInt(h, 16);
      if (!/^[0-9a-fA-F]+$/.test(h) || !Number.isFinite(cp) || cp > 0x10ffff) raiseTokenError(token, 'Mã Unicode không hợp lệ.');
      out += unicodeTextToLuaByteString(String.fromCodePoint(cp)); i = end + 1;
    } else if (/[0-9]/.test(esc)) {
      const m = raw.slice(i).match(/^\d{1,3}/); const v = Number(m[0]);
      if (v > 255) raiseTokenError(token, 'Escape thập phân > 255.');
      out += String.fromCharCode(v); i += m[0].length;
    } else if (esc === '\n') { out += '\n'; i += 1; }
    else if (esc === '\r') { out += '\n'; i += raw[i + 1] === '\n' ? 2 : 1; }
    else raiseTokenError(token, 'Escape không hợp lệ: \\' + esc);
  }
  if (raw[raw.length - 1] !== quote) raiseTokenError(token, 'Chuỗi chưa đóng.');
  return out;
}

function parseLuaNumber(raw, token) {
  let v;
  if (/^0[xX]/.test(raw) && /[pP]/.test(raw)) {
    const m = raw.match(/^0[xX]([0-9a-fA-F]*\.?[0-9a-fA-F]+)[pP]([+-]?\d+)$/);
    if (!m) raiseTokenError(token, 'Hex float không hợp lệ.');
    const p = m[1].split('.');
    let mant = parseInt(p[0] || '0', 16);
    for (let i = 0; i < (p[1] || '').length; i++) mant += parseInt(p[1][i], 16) / Math.pow(16, i + 1);
    v = mant * Math.pow(2, Number(m[2]));
  } else v = Number(raw);
  if (!Number.isFinite(v)) raiseTokenError(token, 'Số không hữu hạn.');
  return v;
}

function tokenizeLua(source) {
  const tokens = [];
  let pos = 0, line = 1, col = 1;
  function adv() {
    const c = source[pos]; pos += 1;
    if (c === '\n') { line += 1; col = 1; } else col += 1;
    return c;
  }
  function consume(n) { let s = ''; for (let i = 0; i < n; i++) s += adv(); return s; }
  function readLongBracket(p) {
    const m = source.slice(p).match(/^\[(=*)\[/);
    if (!m) return null;
    const eq = m[1], close = ']' + eq + ']';
    const start = p + m[0].length;
    const cp = source.indexOf(close, start);
    return { openLen: m[0].length, closePos: cp, closeLen: close.length };
  }
  while (pos < source.length) {
    const sp = pos, sl = line, sc = col;
    const ch = source[pos];
    if (/\s/.test(ch)) {
      let raw = '';
      while (pos < source.length && /\s/.test(source[pos])) raw += adv();
      tokens.push({ type: 'WS', value: raw, raw, line: sl, col: sc });
      continue;
    }
    if (source.startsWith('--', pos)) {
      const lb = readLongBracket(pos + 2);
      if (lb) {
        if (lb.closePos < 0) throw new LuaToolError('Block comment chưa đóng.', sl, sc);
        const ep = lb.closePos + lb.closeLen;
        tokens.push({ type: 'COMMENT', value: '', raw: consume(ep - pos), line: sl, col: sc });
      } else {
        let raw = consume(2);
        while (pos < source.length && source[pos] !== '\n') raw += adv();
        tokens.push({ type: 'COMMENT', value: '', raw, line: sl, col: sc });
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = adv(); let closed = false;
      while (pos < source.length) {
        const cur = source[pos];
        if (cur === q) { adv(); closed = true; break; }
        if (cur === '\n' || cur === '\r') throw new LuaToolError('Chuỗi chưa đóng.', sl, sc);
        if (cur !== '\\') { adv(); continue; }
        adv(); if (pos >= source.length) break;
        const esc = source[pos];
        if (esc === 'z') { adv(); while (pos < source.length && /\s/.test(source[pos])) adv(); continue; }
        if (esc === '\n' || esc === '\r') { adv(); if (esc === '\r' && source[pos] === '\n') adv(); continue; }
        if (/[0-9]/.test(esc)) { let dc = 0; while (pos < source.length && dc < 3 && /[0-9]/.test(source[pos])) { adv(); dc += 1; } continue; }
        if (esc === 'x') { adv(); for (let i = 0; i < 2 && pos < source.length; i++) adv(); continue; }
        if (esc === 'u' && source[pos + 1] === '{') { adv(); adv(); while (pos < source.length && source[pos] !== '}') adv(); if (source[pos] === '}') adv(); continue; }
        adv();
      }
      if (!closed) throw new LuaToolError('Chuỗi chưa đóng.', sl, sc);
      const raw = source.slice(sp, pos);
      const tok = { type: 'STRING', value: '', raw, line: sl, col: sc };
      tok.value = decodeQuotedLuaString(raw, tok); tokens.push(tok); continue;
    }
    if (ch === '[') {
      const lb = readLongBracket(pos);
      if (lb) {
        if (lb.closePos < 0) throw new LuaToolError('Long string chưa đóng.', sl, sc);
        const ep = lb.closePos + lb.closeLen; consume(ep - pos);
        const raw = source.slice(sp, pos);
        let v = source.slice(sp + lb.openLen, lb.closePos);
        v = v.replace(/^\r?\n/, '').replace(/^\r/, '');
        tokens.push({ type: 'STRING', value: unicodeTextToLuaByteString(v), raw, line: sl, col: sc });
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      let raw = '';
      while (pos < source.length && /[A-Za-z0-9_]/.test(source[pos])) raw += adv();
      tokens.push({ type: LUA_KEYWORDS.has(raw) ? 'KEYWORD' : 'IDENTIFIER', value: raw, raw, line: sl, col: sc });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[pos + 1] || ''))) {
      let raw = '';
      if (source.slice(pos, pos + 2).toLowerCase() === '0x') {
        raw += consume(2);
        while (pos < source.length && /[0-9a-fA-F]/.test(source[pos])) raw += adv();
        if (source[pos] === '.' && source[pos + 1] !== '.') {
          raw += adv();
          while (pos < source.length && /[0-9a-fA-F]/.test(source[pos])) raw += adv();
        }
        if (/[pP]/.test(source[pos] || '')) {
          raw += adv(); if (/[+-]/.test(source[pos] || '')) raw += adv();
          const es = pos;
          while (/[0-9]/.test(source[pos] || '')) raw += adv();
          if (pos === es) throw new LuaToolError('Hex exponent cần số.', sl, sc);
        }
      } else {
        if (ch === '.') raw += adv();
        while (/[0-9]/.test(source[pos] || '')) raw += adv();
        if (source[pos] === '.' && source[pos + 1] !== '.') {
          raw += adv();
          while (/[0-9]/.test(source[pos] || '')) raw += adv();
        }
        if (/[eE]/.test(source[pos] || '')) {
          raw += adv(); if (/[+-]/.test(source[pos] || '')) raw += adv();
          const es = pos;
          while (/[0-9]/.test(source[pos] || '')) raw += adv();
          if (pos === es) throw new LuaToolError('Exponent cần số.', sl, sc);
        }
      }
      const tok = { type: 'NUMBER', value: 0, raw, line: sl, col: sc };
      tok.value = parseLuaNumber(raw, tok); tokens.push(tok); continue;
    }
    const op = LUA_OPERATORS.find(c => source.startsWith(c, pos));
    if (op) { consume(op.length); tokens.push({ type: 'OP', value: op, raw: op, line: sl, col: sc }); continue; }
    throw new LuaToolError('Ký tự không hợp lệ: ' + JSON.stringify(ch), sl, sc);
  }
  tokens.push({ type: 'EOF', value: '<eof>', raw: '', line, col: pos });
  return tokens;
}

// ============================================================
// PARSER
// ============================================================
const BINARY_PRECEDENCE = new Map([
  ['or',1],['and',2],['<',3],['>',3],['<=',3],['>=',3],['~=',3],['==',3],
  ['|',4],['~',5],['&',6],['<<',7],['>>',7],['..',8],['+',9],['-',9],
  ['*',10],['/',10],['//',10],['%',10],['^',12]
]);

class LuaParser {
  constructor(tokens) {
    this.tokens = tokens.filter(t => t.type !== 'WS' && t.type !== 'COMMENT');
    this.index = 0;
  }
  current() { return this.tokens[this.index] || this.tokens[this.tokens.length - 1]; }
  peek(o = 1) { return this.tokens[this.index + o] || this.tokens[this.tokens.length - 1]; }
  advance() { const t = this.current(); if (t.type !== 'EOF') this.index += 1; return t; }
  check(v) {
    const token = this.current();
    if (token.value !== v) return false;
    if (v === '<eof>') return token.type === 'EOF';
    if (LUA_KEYWORDS.has(v)) return token.type === 'KEYWORD';
    if (LUA_OPERATORS.includes(v)) return token.type === 'OP';
    return true;
  }
  match(v) { if (this.check(v)) { this.advance(); return true; } return false; }
  expect(v, msg) {
    if (!this.check(v)) raiseTokenError(this.current(), msg || ('Mong đợi ' + v + ', nhận ' + this.current().value + '.'));
    return this.advance();
  }
  expectIdentifier() {
    if (this.current().type !== 'IDENTIFIER') raiseTokenError(this.current(), 'Mong đợi tên.');
    return this.advance();
  }
  skipBalanced(opening, closing) {
    this.expect(opening);
    const stack = [closing];
    let count = 0;
    const pairs = { '(': ')', '[': ']', '{': '}', '<': '>' };

    while (stack.length && this.current().type !== 'EOF' && count < 100000) {
      count++;
      const current = this.current();
      const value = current.value;

      if (current.type === 'OP' && pairs[value]) {
        stack.push(pairs[value]);
        this.advance();
        continue;
      }

      if (current.type === 'OP' && value === '>>') {
        if (stack[stack.length - 1] === '>') stack.pop();
        if (stack[stack.length - 1] === '>') stack.pop();
        this.advance();
        continue;
      }

      if (current.type === 'OP' && value === stack[stack.length - 1]) {
        stack.pop();
        this.advance();
        continue;
      }

      this.advance();
    }

    if (stack.length) {
      raiseTokenError(this.current(), 'Kiểu dữ liệu hoặc dấu ngoặc chưa đóng.');
    }
  }

  skipType() {
    const start = this.index;
    let depth = 0;
    let count = 0;
    const open = ['(', '[', '{', '<'];
    const close = [')', ']', '}', '>'];

    while (this.current().type !== 'EOF' && count < 10000) {
      const token = this.current();
      const value = token.value;
      count++;

      if (depth === 0) {
        if (token.type === 'OP' && [',', ')', '=', ';'].includes(value)) break;
        if (token.type === 'KEYWORD' && !['nil', 'true', 'false'].includes(value)) break;
      }

      if (token.type === 'OP' && open.includes(value)) {
        depth++;
        this.advance();
        continue;
      }

      if (token.type === 'OP' && value === '>>' && depth >= 2) {
        depth -= 2;
        this.advance();
        continue;
      }

      if (token.type === 'OP' && close.includes(value)) {
        if (depth === 0) break;
        depth--;
        this.advance();
        continue;
      }

      this.advance();
    }

    if (this.index === start) {
      raiseTokenError(this.current(), 'Thiếu kiểu dữ liệu sau dấu hai chấm.');
    }
  }

  skipTypeUnion() {
    this.skipTypeIntersection();
    while (this.match('|')) this.skipTypeIntersection();
  }

  skipTypeIntersection() {
    this.skipTypePrimary();
    while (this.match('&')) this.skipTypePrimary();
  }

  skipTypePrimary() {
    if (this.match('?') || this.match('~')) {
      this.skipTypePrimary();
      return;
    }

    if (this.check('(')) {
      this.skipBalanced('(', ')');
      if (this.match('->')) this.skipTypeUnion();
      return;
    }

    if (this.check('{')) {
      this.skipBalanced('{', '}');
      return;
    }

    const token = this.current();
    if (
      token.type !== 'IDENTIFIER' &&
      token.type !== 'KEYWORD' &&
      token.type !== 'STRING' &&
      token.type !== 'NUMBER'
    ) {
      raiseTokenError(token, 'Kiểu dữ liệu không hợp lệ.');
    }

    const isTypeof = token.value === 'typeof';
    this.advance();

    while (this.match('.')) this.expectIdentifier();

    if (this.check('<')) this.skipBalanced('<', '>');
    if (isTypeof && this.check('(')) this.skipBalanced('(', ')');
    if (this.match('?')) return;
  }

  skipGenericsIfAny() {
    if (this.check('<')) this.skipBalanced('<', '>');
  }
  parse() { const body = this.parseBlock(new Set(['<eof>'])); this.expect('<eof>'); return { type: 'Chunk', body }; }
  parseBlock(stops) {
    const s = [];
    while (this.current().type !== 'EOF' && !(stops.has(this.current().value) && this.current().type === 'KEYWORD')) {
      if (this.match(';')) continue;
      s.push(this.parseStatement());
      this.match(';');
    }
    return s;
  }
  parseStatement() {
    const token = this.current();
    if (this.match('local')) {
      if (this.match('function')) {
        const n = this.expectIdentifier();
        this.skipGenericsIfAny();
        const f = this.parseFunctionBody(false);
        return { type: 'LocalFunction', name: n.value, functionNode: f, token };
      }
      const names = [this.expectIdentifier().value];
      if (this.match(':')) this.skipType();
      while (this.match(',')) {
        names.push(this.expectIdentifier().value);
        if (this.match(':')) this.skipType();
      }
      const values = this.match('=') ? this.parseExpressionList() : [];
      return { type: 'Local', names, values, token };
    }
    if (this.match('function')) {
      let t = { type: 'Identifier', name: this.expectIdentifier().value, token };
      let hasM = false;
      while (this.check('.') || this.check(':')) {
        const sep = this.advance().value;
        const f = this.expectIdentifier();
        t = { type: 'Member', object: t, key: f.value, token: f };
        if (sep === ':') hasM = true;
      }
      this.skipGenericsIfAny();
      const fn = this.parseFunctionBody(hasM);
      return { type: 'FunctionDeclaration', target: t, functionNode: fn, token };
    }
    if (this.match('if')) {
      const br = [];
      let c = this.parseExpression();
      this.expect('then');
      br.push({ condition: c, body: this.parseBlock(new Set(['elseif','else','end'])) });
      while (this.match('elseif')) {
        c = this.parseExpression();
        this.expect('then');
        br.push({ condition: c, body: this.parseBlock(new Set(['elseif','else','end'])) });
      }
      const o = this.match('else') ? this.parseBlock(new Set(['end'])) : null;
      this.expect('end');
      return { type: 'If', branches: br, otherwise: o, token };
    }
    if (this.match('while')) {
      const c = this.parseExpression();
      this.expect('do');
      const b = this.parseBlock(new Set(['end']));
      this.expect('end');
      return { type: 'While', condition: c, body: b, token };
    }
    if (this.match('repeat')) {
      const b = this.parseBlock(new Set(['until']));
      this.expect('until');
      const c = this.parseExpression();
      return { type: 'Repeat', body: b, condition: c, token };
    }
    if (this.match('for')) {
      const fn = this.expectIdentifier().value;
      if (this.match(':')) this.skipType();
      if (this.match('=')) {
        const init = this.parseExpression();
        this.expect(',');
        const lim = this.parseExpression();
        const st = this.match(',') ? this.parseExpression() : { type: 'Number', value: 1, token };
        this.expect('do');
        const b = this.parseBlock(new Set(['end']));
        this.expect('end');
        return { type: 'NumericFor', name: fn, initial: init, limit: lim, step: st, body: b, token };
      }
      const names = [fn];
      while (this.match(',')) {
        names.push(this.expectIdentifier().value);
        if (this.match(':')) this.skipType();
      }
      if (!this.match('in')) raiseTokenError(this.current(), 'Cần "in".');
      const iters = this.parseExpressionList();
      this.expect('do');
      const b = this.parseBlock(new Set(['end']));
      this.expect('end');
      return { type: 'GenericFor', names, iterators: iters, body: b, token };
    }
    if (this.match('do')) {
      const b = this.parseBlock(new Set(['end']));
      this.expect('end');
      return { type: 'Do', body: b, token };
    }
    if (this.match('return')) {
      const nx = this.current();
      const end = nx.type === 'EOF' || (nx.type === 'KEYWORD' && ['end','else','elseif','until'].includes(nx.value)) || (nx.type === 'OP' && nx.value === ';');
      return { type: 'Return', values: end ? [] : this.parseExpressionList(), token };
    }
    if (this.match('break')) return { type: 'Break', token };
    if (this.check('continue') && this.current().type === 'KEYWORD') {
      const t = this.advance();
      return { type: 'Continue', token: t };
    }
    if (this.check('type') && this.current().type === 'IDENTIFIER' && this.peek().type === 'IDENTIFIER') {
      this.advance(); this.advance(); this.skipGenericsIfAny();
      if (this.match('=')) {
        let depth = 0;
        while (this.current().type !== 'EOF') {
          const v = this.current().value;
          if (depth === 0 && (v === ';' || (this.current().line > token.line && !['|','&','.','<','>'].includes(v)))) break;
          if (['(','[','{','<'].includes(v)) depth += 1;
          else if ([')',']','}','>'].includes(v)) { if (depth === 0) break; depth -= 1; }
          this.advance();
        }
      }
      return { type: 'Nop', token };
    }
    if (this.check('export') && this.peek().type === 'IDENTIFIER' && this.peek().value === 'type') {
      this.advance(); this.advance();
      if (this.current().type === 'IDENTIFIER') this.advance();
      this.skipGenericsIfAny();
      if (this.match('=')) {
        let depth = 0;
        while (this.current().type !== 'EOF') {
          const v = this.current().value;
          if (depth === 0 && (v === ';' || (this.current().line > token.line && !['|','&','.',',','?','<','>'].includes(v)))) break;
          if (['(','[','{','<'].includes(v)) depth += 1;
          else if ([')',']','}','>'].includes(v)) { if (depth === 0) break; depth -= 1; }
          this.advance();
        }
      }
      return { type: 'Nop', token };
    }
    const first = this.parsePrefixExpression();
    const cops = ['+=','-=','*=','/=','%=','^=','..=','//='];
    if (cops.includes(this.current().value)) {
      const opRaw = this.advance().value;
      const operator = opRaw.slice(0, -1);
      if (!['Identifier','Member','Index'].includes(first.type)) {
        raiseTokenError(first.token || token, 'Lvalue không hợp lệ.');
      }
      return {
        type: 'CompoundAssignment',
        target: first,
        operator,
        value: this.parseExpression(),
        token
      };
    }
    if (this.check('=') || this.check(',')) {
      const targets = [first];
      while (this.match(',')) targets.push(this.parsePrefixExpression());
      this.expect('=');
      const values = this.parseExpressionList();
      for (const t of targets) {
        if (!['Identifier','Member','Index'].includes(t.type)) raiseTokenError(t.token || token, 'Lvalue không hợp lệ.');
      }
      return { type: 'Assignment', targets, values, token };
    }
    if (first.type !== 'Call' && first.type !== 'MethodCall') raiseTokenError(token, 'Câu lệnh phải là gán hoặc gọi hàm.');
    return { type: 'CallStatement', expression: first, token };
  }
  parseExpressionList() {
    const e = [this.parseExpression()];
    while (this.match(',')) e.push(this.parseExpression());
    return e;
  }
  parseFunctionBody(addSelf) {
    this.expect('(');
    const params = addSelf ? ['self'] : [];
    let isVararg = false;
    if (!this.check(')')) {
      while (true) {
        if (this.check('...')) {
          this.advance();
          isVararg = true;
          if (this.match(':')) this.skipType();
          break;
        }
        params.push(this.expectIdentifier().value);
        if (this.match(':')) this.skipType();
        if (!this.match(',')) break;
      }
    }
    this.expect(')');
    if (this.match(':')) this.skipType();
    const body = this.parseBlock(new Set(['end']));
    this.expect('end');
    return { type: 'Function', parameters: params, isVararg, body };
  }
  parseExpression(minPrec = 1) {
    let left = this.parseUnaryExpression();
    while (true) {
      const current = this.current();
      const op = current.value;
      const p = (current.type === 'OP' || current.type === 'KEYWORD') ? BINARY_PRECEDENCE.get(op) : undefined;
      if (p === undefined || p < minPrec) break;
      const ot = this.advance();
      const ra = op === '^' || op === '..';
      const right = this.parseExpression(ra ? p : p + 1);
      left = { type: 'Binary', operator: op, left, right, token: ot };
    }
    while (this.check('::')) { this.advance(); this.skipType(); }
    return left;
  }
  parseUnaryExpression() {
    const current = this.current();
    const isUnary = (current.type === 'KEYWORD' && current.value === 'not') || (current.type === 'OP' && ['-','#','~'].includes(current.value));
    if (isUnary) {
      const t = this.advance();
      const precedence = t.value === 'not' ? 3 : 11;
      return {
        type: 'Unary',
        operator: t.value,
        value: this.parseExpression(precedence),
        token: t
      };
    }
    return this.parseSimpleExpression();
  }
  parseSimpleExpression() {
    const token = this.current();
    if (token.type === 'KEYWORD' && token.value === 'if') return this.parseIfExpression();
    if (this.match('nil')) return { type: 'Nil', token };
    if (this.match('true')) return { type: 'Boolean', value: true, token };
    if (this.match('false')) return { type: 'Boolean', value: false, token };
    if (token.type === 'NUMBER') { this.advance(); return { type: 'Number', value: token.value, raw: token.raw, token }; }
    if (token.type === 'STRING') { this.advance(); return { type: 'String', value: token.value, token }; }
    if (this.match('function')) {
      this.skipGenericsIfAny();
      return this.parseFunctionBody(false);
    }
    if (this.check('{')) return this.parseTableConstructor();
    if (this.check('...')) { this.advance(); return { type: 'Vararg', token }; }
    return this.parsePrefixExpression();
  }
  parseIfExpression() {
    const token = this.expect('if');
    const branches = [];
    let condition = this.parseExpression();
    this.expect('then');
    let value = this.parseExpression();
    branches.push({ condition, value });
    while (this.match('elseif')) {
      condition = this.parseExpression();
      this.expect('then');
      value = this.parseExpression();
      branches.push({ condition, value });
    }
    this.expect('else');
    const otherwise = this.parseExpression();
    return { type: 'IfExpression', branches, otherwise, token };
  }
  parsePrefixExpression() {
    let expression;

    if (this.current().type === 'IDENTIFIER') {
      const token = this.advance();
      expression = {
        type: 'Identifier',
        name: token.value,
        token
      };
    } else if (this.match('(')) {
      const token = this.tokens[this.index - 1];
      const value = this.parseExpression();
      this.expect(')');
      expression = {
        type: 'Paren',
        value,
        token
      };
    } else {
      raiseTokenError(this.current(), 'Mong đợi identifier hoặc (expr).');
    }

    while (true) {
      if (this.match('.')) {
        const key = this.expectIdentifier();
        expression = {
          type: 'Member',
          object: expression,
          key: key.value,
          token: key
        };
      } else if (this.match('[')) {
        const key = this.parseExpression();
        this.expect(']');
        expression = {
          type: 'Index',
          object: expression,
          key,
          token: this.current()
        };
      } else if (this.match(':')) {
        const method = this.expectIdentifier();
        const args = this.parseCallArguments();
        expression = {
          type: 'MethodCall',
          object: expression,
          method: method.value,
          argumentsList: args,
          token: method
        };
      } else if (
        this.check('(') ||
        this.check('{') ||
        this.current().type === 'STRING'
      ) {
        const token = this.current();
        const args = this.parseCallArguments();
        expression = {
          type: 'Call',
          callee: expression,
          argumentsList: args,
          token
        };
      } else {
        break;
      }
    }

    return expression;
  }

  parseCallArguments() {
    if (this.check('(')) return this.parseArguments();
    if (this.check('{')) return [this.parseTableConstructor()];

    if (this.current().type === 'STRING') {
      const token = this.advance();
      return [{
        type: 'String',
        value: token.value,
        token
      }];
    }

    raiseTokenError(
      this.current(),
      'Không tìm thấy đối số hợp lệ cho lời gọi hàm.'
    );
  }
  parseArguments() {
    this.expect('(');
    const a = this.check(')') ? [] : this.parseExpressionList();
    this.expect(')');
    return a;
  }
  parseTableConstructor() {
    const token = this.expect('{');
    const fields = [];
    while (!this.check('}') && this.current().type !== 'EOF') {
      if (this.match('[')) {
        const k = this.parseExpression();
        this.expect(']');
        this.expect('=');
        fields.push({ key: k, value: this.parseExpression() });
      } else if (this.current().type === 'IDENTIFIER' && this.peek().value === '=') {
        const k = this.advance(); this.advance();
        fields.push({ key: { type: 'String', value: k.value, token: k }, value: this.parseExpression() });
      } else fields.push({ key: null, value: this.parseExpression() });
      if (!this.match(',') && !this.match(';')) break;
    }
    this.expect('}');
    return { type: 'Table', fields, token };
  }
}

// ============================================================
// CONSTANT FOLDER
// ============================================================
function foldConstant(node) {
  if (!node || typeof node !== 'object') return node;
  if (node.type === 'Unary') {
    const v = foldConstant(node.value);
    if (['Number','Boolean','Nil','String'].includes(v.type)) {
      const val = v.type === 'Nil' ? null : v.value;
      if (node.operator === '-' && typeof val === 'number') return { type: 'Number', value: -val, token: node.token };
      if (node.operator === 'not') return { type: 'Boolean', value: !(val !== null && val !== false && val !== undefined), token: node.token };
      if (node.operator === '#' && typeof val === 'string') return { type: 'Number', value: stringToUtf8Bytes(val).length, token: node.token };
    }
    return { ...node, value: v };
  }
  if (node.type !== 'Binary') return node;
  const l = foldConstant(node.left);
  if (node.operator === 'and' && ['Boolean','Nil'].includes(l.type)) {
    const lv = l.type === 'Nil' ? null : l.value;
    return lv ? foldConstant(node.right) : l;
  }
  if (node.operator === 'or' && ['Boolean','Nil'].includes(l.type)) {
    const lv = l.type === 'Nil' ? null : l.value;
    return lv ? l : foldConstant(node.right);
  }
  const r = foldConstant(node.right);
  const lits = ['Number','Boolean','Nil','String'];
  if (!lits.includes(l.type) || !lits.includes(r.type)) return { ...node, left: l, right: r };
  const lv = l.type === 'Nil' ? null : l.value;
  const rv = r.type === 'Nil' ? null : r.value;
  let res;
  try {
    switch (node.operator) {
      case '+': if (typeof lv === 'number' && typeof rv === 'number') res = lv + rv; break;
      case '-': if (typeof lv === 'number' && typeof rv === 'number') res = lv - rv; break;
      case '*': if (typeof lv === 'number' && typeof rv === 'number') res = lv * rv; break;
      case '/': if (typeof lv === 'number' && typeof rv === 'number' && rv !== 0) res = lv / rv; break;
      case '//': if (typeof lv === 'number' && typeof rv === 'number' && rv !== 0) res = Math.floor(lv / rv); break;
      case '%': if (typeof lv === 'number' && typeof rv === 'number' && rv !== 0) res = lv - Math.floor(lv / rv) * rv; break;
      case '^': if (typeof lv === 'number' && typeof rv === 'number') res = Math.pow(lv, rv); break;
      case '..': if (['string','number'].includes(typeof lv) && ['string','number'].includes(typeof rv)) res = String(lv) + String(rv); break;
      case '==': res = lv === rv; break;
      case '~=': res = lv !== rv; break;
      case '<': if (typeof lv === typeof rv && ['number','string'].includes(typeof lv)) res = lv < rv; break;
      case '<=': if (typeof lv === typeof rv && ['number','string'].includes(typeof lv)) res = lv <= rv; break;
      case '>': if (typeof lv === typeof rv && ['number','string'].includes(typeof lv)) res = lv > rv; break;
      case '>=': if (typeof lv === typeof rv && ['number','string'].includes(typeof lv)) res = lv >= rv; break;
    }
  } catch (e) { return { ...node, left: l, right: r }; }
  if (res === undefined || (typeof res === 'number' && !Number.isFinite(res))) return { ...node, left: l, right: r };
  if (res === null) return { type: 'Nil', token: node.token };
  if (typeof res === 'boolean') return { type: 'Boolean', value: res, token: node.token };
  if (typeof res === 'number') return { type: 'Number', value: res, token: node.token };
  if (typeof res === 'string') return { type: 'String', value: res, token: node.token };
  return { ...node, left: l, right: r };
}

// ============================================================
// COMPILER (AST → Bytecode SoA)
// ============================================================
const VM_OPCODE_NAMES = [
  'LOADK','MOVE','LOADNIL','LOADBOOL','ADD','SUB','MUL','DIV','IDIV','MOD','POW','UNM',
  'CONCAT','LEN','NOT','EQ','NEQ','LT','LE','GT','GE','JMP','TEST','TESTSET','CALL','CALLVAR',
  'RETURN','RETURNVAR','RETURNMULTI','GETGLOBAL','SETGLOBAL','GETTABLE','SETTABLE','NEWTABLE','SELF','CLOSURE',
  'VARARG','VARARGTABLE','FORPREP','FORLOOP','TFORLOOP','TFORPREP','NOP','HALT','GETUPVAL',
  'SETUPVAL','JMPIF','JMPIFNOT','BAND','BOR','BXOR','SHL','SHR','BNOT','SETLIST'
];

const OP_FIELD_MAP = {
  LOADK:['a'], MOVE:['a','b'], LOADNIL:['a'], LOADBOOL:['a'],
  ADD:['a','b','c'], SUB:['a','b','c'], MUL:['a','b','c'], DIV:['a','b','c'], IDIV:['a','b','c'], MOD:['a','b','c'], POW:['a','b','c'],
  UNM:['a','b'], CONCAT:['a','b','c'], LEN:['a','b'], NOT:['a','b'], BNOT:['a','b'],
  EQ:['a','b','c'], NEQ:['a','b','c'], LT:['a','b','c'], LE:['a','b','c'], GT:['a','b','c'], GE:['a','b','c'],
  BAND:['a','b','c'], BOR:['a','b','c'], BXOR:['a','b','c'], SHL:['a','b','c'], SHR:['a','b','c'],
  JMPIF:['a'], JMPIFNOT:['a'], TEST:['a'], TESTSET:['a','b'],
  CALL:['a'], CALLVAR:['a'], RETURN:['a'], RETURNVAR:['a'], RETURNMULTI:['a','c'],
  GETGLOBAL:['a'], SETGLOBAL:['a'], GETTABLE:['a','b','c'], SETTABLE:['a','b','c'],
  NEWTABLE:['a'], SELF:['a','b','c'], CLOSURE:['a'], VARARG:['a'], VARARGTABLE:['a'],
  FORPREP:['a','b','c'], FORLOOP:['a','b','c'], TFORLOOP:['a'],
  GETUPVAL:['a'], SETUPVAL:['a'], SETLIST:['a','c']
};

class LuaBytecodeCompiler {
  constructor(parent = null, functionNode = null) {
    this.parent = parent;
    this.functionNode = functionNode;
    this.locals = [];
    this.scopeDepth = 0;
    this.nextRegister = 1;
    this.code = [];
    this.constants = [];
    this.constantMap = new Map();
    this.functions = [];
    this.upvalues = [];
    this.upvalueMap = new Map();
    this.loopStack = [];
    this.parameterCount = functionNode ? functionNode.parameters.length : 0;
    this.isVararg = functionNode ? !!functionNode.isVararg : false;
  }
  alloc() { const r = this.nextRegister; this.nextRegister += 1; return r; }
  allocBlock(n) { const f = this.nextRegister; this.nextRegister += n; return f; }
  emit(name, a = 0, b = 0, c = 0, d = 0) { this.code.push({ name, a, b, c, d }); return this.code.length; }
  patch(idx, field, val) { this.code[idx - 1][field] = val; }
  addConstant(type, value) {
    const key = type + ':' + (type === 'String' ? value : String(value));
    if (this.constantMap.has(key)) return this.constantMap.get(key);
    const i = this.constants.length + 1;
    this.constants.push({ type, value });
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
    this.locals.push({ name, register: r, depth: this.scopeDepth });
    return r;
  }
  resolveName(name) {
    for (let i = this.locals.length - 1; i >= 0; i--) {
      if (this.locals[i].name === name) return { type: 'local', register: this.locals[i].register };
    }
    if (this.upvalueMap.has(name)) return { type: 'upvalue', index: this.upvalueMap.get(name) };
    if (this.parent) {
      const ps = this.parent.resolveName(name);
      if (ps.type === 'local' || ps.type === 'upvalue') {
        const i = this.upvalues.length + 1;
        this.upvalues.push(ps.type === 'local' ? [0, ps.register] : [1, ps.index]);
        this.upvalueMap.set(name, i);
        return { type: 'upvalue', index: i };
      }
    }
    return { type: 'global', name };
  }
  compileChild(fn) {
    const c = new LuaBytecodeCompiler(this, fn);
    c.compileFunction();
    this.functions.push(c.prototype);
    return this.functions.length;
  }
  compileExpr(orig) {
    const node = foldConstant(orig);
    if (node.type === 'Paren') return this.compileExpr(node.value);
    if (['Number','String','Boolean'].includes(node.type)) {
      const r = this.alloc();
      this.emit('LOADK', r, this.addConstant(node.type, node.value));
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

  compileCall(node, wants) {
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
      first = this.allocBlock(totalArguments + 1);
      this.emit('SELF', first, objectRegister, methodRegister);
      argumentOffset = 2;
    } else {
      const functionRegister = this.compileExpr(node.callee);
      totalArguments = node.argumentsList.length;
      first = this.allocBlock(totalArguments + 1);
      this.emit('MOVE', first, functionRegister);
      argumentOffset = 1;
    }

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
    if (target.type === 'Identifier') return { kind: 'name', storage: this.resolveName(target.name) };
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
      const vrs = this.compileExpressionList(s.values, s.names.length);
      const lrs = s.names.map(n => this.declareLocal(n));
      for (let i = 0; i < lrs.length; i++) {
        if (i < vrs.length) this.emit('MOVE', lrs[i], vrs[i]);
        else this.emit('LOADNIL', lrs[i]);
      }
      return;
    }
    if (s.type === 'LocalFunction') {
      const r = this.declareLocal(s.name);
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
      const vs = this.compileExpressionList(s.values, ts.length);
      for (let i = 0; i < ts.length; i++) {
        if (i < vs.length) this.assignLValue(ts[i], vs[i]);
        else {
          const nr = this.alloc();
          this.emit('LOADNIL', nr);
          this.assignLValue(ts[i], nr);
        }
      }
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
      const sj = this.emit('JMP', 0);
      const bs = this.code.length + 1;
      this.beginScope();
      for (let i = 0; i < s.names.length; i++) {
        const reg = base + 3 + i;
        this.locals.push({ name: s.names[i], register: reg, depth: this.scopeDepth });
        if (reg >= this.nextRegister) this.nextRegister = reg + 1;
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
      soa
    };
    return this.prototype;
  }
}

function randomizeRegisterLayout(p) {
  const off = randomInteger(17, 193);
  p.registerOffset = off;
  for (let i = 0; i < p.soa.opcodes.length; i++) {
    const fields = OP_FIELD_MAP[p.soa.opcodes[i]] || [];
    for (const f of fields) {
      if (f === 'a') p.soa.regA[i] += off;
      else if (f === 'b') p.soa.regB[i] += off;
      else if (f === 'c') p.soa.regC[i] += off;
      else if (f === 'd') p.soa.regD[i] += off;
    }
  }
  p.maxRegister += off;
  for (const child of p.functions) {
    for (const d of child.upvalues) if (d[0] === 0) d[1] += off;
    randomizeRegisterLayout(child);
  }
  return p;
}

// ============================================================
// ENCRYPTOR
// ============================================================
function createPayloadAlphabet() {
  const src = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}\\|;:'\",.<>/?~`";
  const chars = Array.from(src);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function createPayloadSBox() {
  const box = Array.from({ length: 256 }, (_, i) => i);
  for (let i = box.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [box[i], box[j]] = [box[j], box[i]];
  }
  return box;
}

function encodeBlob94(bytes, alphabet) {
  const data = Array.from(bytes || [], value => Number(value) & 255);
  if (!alphabet || alphabet.length !== 94 || new Set(alphabet).size !== 94) {
    throw new Error('Bảng mã Base94 không hợp lệ.');
  }
  let out = '/@@';
  for (let i = 0; i < data.length; i += 4) {
    const b0 = data[i] || 0;
    const b1 = data[i + 1] || 0;
    const b2 = data[i + 2] || 0;
    const b3 = data[i + 3] || 0;
    let value = ((b0 * 256 + b1) * 256 + b2) * 256 + b3;
    const block = new Array(5);
    for (let j = 4; j >= 0; j--) {
      const digit = value % 94;
      block[j] = alphabet[digit];
      value = Math.floor(value / 94);
    }
    if (value !== 0) throw new Error('Khối Base94 vượt giới hạn.');
    out += block.join('');
  }
  return out;
}

function luaQuotedStringLiteral(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function luaPackedBlobLiteral(value, keys) {
  return luaQuotedStringLiteral(encodeBlob94(value, keys.alphabet));
}

function encodePayloadAlphabet(bytes, keys) {
  const sbox = keys.payloadSBox;
  const out = new Array(bytes.length);
  let roll = keys.payloadRollKey;
  for (let i = 0; i < bytes.length; i++) {
    const pos = i + 1;
    const m1 = (keys.payloadFirstKey + pos * 31) % 256;
    const m2 = xorByte(keys.payloadSecondKey, (i * 17) % 256);
    const m3 = (roll + pos * 13) % 256;
    const mixed = xorByte(xorByte(xorByte(bytes[i], m1), m2), m3);
    const enc = sbox[mixed];
    out[i] = enc;
    roll = (enc * 33 + roll + pos) % 256;
  }
  return encodeBlob94(out, keys.alphabet);
}

function createKeyCapsule(keys) {
  const seedA = randomInteger(1, 255);
  const seedB = randomInteger(1, 255);
  const seedC = randomInteger(1, 255);
  const values = [keys.firstKey, keys.secondKey, keys.bytecodeKey, keys.operandKey, keys.payloadFirstKey, keys.payloadSecondKey, keys.rollSeed, keys.payloadRollKey];
  const capsule = [seedA, seedB, seedC];
  for (let i = 1; i <= values.length; i++) {
    const mask = (seedA + i * seedB + i * i * seedC + i * 29) % 256;
    capsule.push(xorByte(values[i - 1], mask));
  }
  return capsule;
}

function createRandomOpcodeMap() {
  const avail = Array.from({ length: 256 }, (_, i) => i);
  for (let i = avail.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [avail[i], avail[j]] = [avail[j], avail[i]];
  }
  const m = {};
  VM_OPCODE_NAMES.forEach((n, i) => { m[n] = avail[i]; });
  return m;
}

function encodeNumberExpression(n, keys) {
  if (!Number.isSafeInteger(n)) return String(n);
  const negative = n < 0;
  const value = Math.abs(n);
  if (value > 0xffffffff) return String(n);
  const bytes = [Math.floor(value / 16777216) % 256, Math.floor(value / 65536) % 256, Math.floor(value / 256) % 256, value % 256];
  const literal = luaPackedBlobLiteral(bytes, keys);
  const expression = '__num(' + literal + ')';
  return negative ? '(-' + expression + ')' : expression;
}

// ============================================================
// SERIALIZER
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
function serializePrototype(p, opcodeMap, keys) {
  const out = [];
  function write(c) {
    appendVarint(out, c.parameterCount);
    appendVarint(out, c.maxRegister);
    appendVarint(out, c.registerOffset);
    appendVarint(out, c.isVararg ? 1 : 0);
    appendVarint(out, c.upvalues.length);
    for (const d of c.upvalues) { appendVarint(out, d[0]); appendVarint(out, d[1]); }
    appendVarint(out, c.soa.opcodes.length);
    let roll = keys.rollSeed;
    for (let i = 0; i < c.soa.opcodes.length; i++) {
      const pos = i + 1;
      const pk = xorByte(keys.bytecodeKey, (pos * 37 + keys.operandKey) % 256);
      const opcodeKey = xorByte(keys.bytecodeKey, (pos * 53 + keys.operandKey * 7 + roll) % 256);
      const encodedOpcode = xorByte(opcodeMap[c.soa.opcodes[i]], opcodeKey);
      appendVarint(out, encodedOpcode);
      roll = (encodedOpcode + roll * 17 + pos) % 256;
      appendVarint(out, xorInt(c.soa.regA[i], pk));
      appendVarint(out, xorInt(c.soa.regB[i], pk));
      appendVarint(out, xorInt(c.soa.regC[i], pk));
      appendVarint(out, xorInt(c.soa.regD[i], pk));
    }
    appendVarint(out, c.constants.length);
    for (const k of c.constants) {
      if (k.type === 'String') {
        appendVarint(out, 1);
        appendBytes(out, stringToUtf8Bytes(k.value).map(b => xorByte(xorByte(b, keys.firstKey), keys.secondKey)));
      } else if (k.type === 'Number') {
        appendVarint(out, 2);
        appendBytes(out, stringToUtf8Bytes(Object.is(k.value, -0) ? '-0' : String(k.value)));
      } else if (k.type === 'Boolean') {
        appendVarint(out, 3);
        appendVarint(out, k.value ? 1 : 0);
      } else appendVarint(out, 0);
    }
    appendVarint(out, c.functions.length);
    for (const f of c.functions) write(f);
  }
  write(p);
  return out;
}
function calculateHash(p, opcodeMap, keys, h = 5381) {
  const M = 2147483647;
  const add = v => {
    const n = ((v % M) + M) % M;
    h = (h * 33 + n) % M;
  };
  add(p.parameterCount);
  add(p.maxRegister);
  add(p.registerOffset);
  add(p.isVararg ? 1 : 0);
  for (const d of p.upvalues) { add(d[0]); add(d[1]); }
  let roll = keys.rollSeed;
  for (let i = 0; i < p.soa.opcodes.length; i++) {
    const pos = i + 1;
    const opcodeKey = xorByte(keys.bytecodeKey, (pos * 53 + keys.operandKey * 7 + roll) % 256);
    const encodedOpcode = xorByte(opcodeMap[p.soa.opcodes[i]], opcodeKey);
    const fs = [encodedOpcode, p.soa.regA[i], p.soa.regB[i], p.soa.regC[i], p.soa.regD[i]];
    for (const x of fs) add(x);
    roll = (encodedOpcode + roll * 17 + pos) % 256;
  }
  for (const k of p.constants) {
    if (k.type === 'String') {
      add(1);
      for (const b of stringToUtf8Bytes(k.value)) add(xorByte(xorByte(b, keys.firstKey), keys.secondKey));
    } else if (k.type === 'Number') { add(2); add(k.value); }
    else if (k.type === 'Boolean') { add(3); add(k.value ? 1 : 0); }
    else add(0);
  }
  for (const c of p.functions) h = calculateHash(c, opcodeMap, keys, h);
  return h;
}

function calculatePayloadChecksum(bytes, keys) {
  const M = 2147483647;
  let h = (keys.bytecodeKey * 257 + keys.operandKey * 17 + keys.payloadFirstKey * 31 + keys.payloadSecondKey + keys.payloadRollKey * 43 + keys.rollSeed * 7) % M;
  for (let i = 0; i < bytes.length; i++) {
    h = (h * 65599 + bytes[i] + keys.firstKey + (((i + 1) % 251) * keys.secondKey)) % M;
  }
  return h;
}

// ============================================================
// VM GENERATOR
// ============================================================
function generateLuaRuntime(prototype, opcodeMap, keys) {
  const dispatch = [];
  const add = (n, b) => dispatch.push('__op==' + opcodeMap[n] + ' then ' + b);
  add('LOADK', '__set(__r,__a,__read(__p,__b))');
  add('MOVE', '__set(__r,__a,__get(__r,__b))');
  add('LOADNIL', '__set(__r,__a,nil)');
  add('LOADBOOL', '__set(__r,__a,__b~=0)');
  add('ADD', '__set(__r,__a,__get(__r,__b)+__get(__r,__c))');
  add('SUB', '__set(__r,__a,__get(__r,__b)-__get(__r,__c))');
  add('MUL', '__set(__r,__a,__get(__r,__b)*__get(__r,__c))');
  add('DIV', '__set(__r,__a,__get(__r,__b)/__get(__r,__c))');
  add('IDIV', '__set(__r,__a,math.floor(__get(__r,__b)/__get(__r,__c)))');
  add('MOD', '__set(__r,__a,__get(__r,__b)%__get(__r,__c))');
  add('POW', '__set(__r,__a,__get(__r,__b)^__get(__r,__c))');
  add('UNM', '__set(__r,__a,-__get(__r,__b))');
  add('CONCAT', '__set(__r,__a,__get(__r,__b)..__get(__r,__c))');
  add('LEN', '__set(__r,__a,#__get(__r,__b))');
  add('NOT', '__set(__r,__a,not __get(__r,__b))');
  add('BNOT', '__set(__r,__a,__bitnot(__get(__r,__b)))');
  add('EQ', '__set(__r,__a,__get(__r,__b)==__get(__r,__c))');
  add('NEQ', '__set(__r,__a,__get(__r,__b)~=__get(__r,__c))');
  add('LT', '__set(__r,__a,__get(__r,__b)<__get(__r,__c))');
  add('LE', '__set(__r,__a,__get(__r,__b)<=__get(__r,__c))');
  add('GT', '__set(__r,__a,__get(__r,__b)>__get(__r,__c))');
  add('GE', '__set(__r,__a,__get(__r,__b)>=__get(__r,__c))');
  add('BAND', '__set(__r,__a,__band(__get(__r,__b),__get(__r,__c)))');
  add('BOR', '__set(__r,__a,__bor(__get(__r,__b),__get(__r,__c)))');
  add('BXOR', '__set(__r,__a,__bitxor(__get(__r,__b),__get(__r,__c)))');
  add('SHL', '__set(__r,__a,__shl(__get(__r,__b),__get(__r,__c)))');
  add('SHR', '__set(__r,__a,__shr(__get(__r,__b),__get(__r,__c)))');
  add('JMP', '__pc=__a');
  add('JMPIF', 'if __get(__r,__a) then __pc=__b end');
  add('JMPIFNOT', 'if not __get(__r,__a) then __pc=__b end');
  add('TEST', 'if (not not __get(__r,__a))~=(__b~=0) then __pc=__pc+1 end');
  add('TESTSET', 'if (not not __get(__r,__b))==(__c~=0) then __set(__r,__a,__get(__r,__b)) else __pc=__pc+1 end');
  add('CALL', 'local __fn=__get(__r,__a);local __args={["n"]=0};for __i=1,__b-1 do __args.n=__args.n+1;__args[__args.n]=__get(__r,__a+__i) end;local __res=__pack(__fn(__unpack(__args,1,__args.n)));if __c==65535 then __set(__r,__a,{[__VARARG_TAG]=true,["values"]=__res}) elseif __c>0 then for __i=1,__c do __set(__r,__a+__i-1,__res[__i]) end end');
  add('CALLVAR', 'local __fn=__get(__r,__a);local __args={["n"]=0};local __n=__b-1;for __i=1,__n do local __v=__get(__r,__a+__i);if __i==__n and type(__v)=="table" and __v[__VARARG_TAG] then local __vv=__v.values;for __j=1,__vv.n do __args.n=__args.n+1;__args[__args.n]=__vv[__j] end else __args.n=__args.n+1;__args[__args.n]=__v end end;local __res=__pack(__fn(__unpack(__args,1,__args.n)));if __c==65535 then __set(__r,__a,{[__VARARG_TAG]=true,["values"]=__res}) elseif __c>0 then for __i=1,__c do __set(__r,__a+__i-1,__res[__i]) end end');
  add('RETURN', 'local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;return __unpack(__vs,1,__b)');
  add('RETURNVAR', 'local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;for __i=1,__varargCount do __vs[__b+__i]=__varargs[__i] end;return __unpack(__vs,1,__b+__varargCount)');
  add('RETURNMULTI', 'local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;local __tail=__get(__r,__c);if __tail and __tail[__VARARG_TAG] then __tail=__tail.values end;local __count=__tail and (__tail.n or #__tail) or 0;for __i=1,__count do __vs[__b+__i]=__tail[__i] end;return __unpack(__vs,1,__b+__count)');
  add('GETGLOBAL', '__set(__r,__a,__env[__read(__p,__b)])');
  add('SETGLOBAL', '__env[__read(__p,__b)]=__get(__r,__a)');
  add('GETTABLE', '__set(__r,__a,__get(__r,__b)[__get(__r,__c)])');
  add('SETTABLE', '__get(__r,__a)[__get(__r,__b)]=__get(__r,__c)');
  add('SETLIST', 'local __v=__get(__r,__c);local __t=__get(__r,__a);if __v and __v[__VARARG_TAG] then local __values=__v.values;for __i=1,__values.n do __t[__b+__i-1]=__values[__i] end else __t[__b]=__v end');
  add('NEWTABLE', '__set(__r,__a,{})');
  add('SELF', 'local __o=__get(__r,__b);__set(__r,__a,__o[__get(__r,__c)]);__set(__r,__a+1,__o)');
  add('CLOSURE', 'local __ch=__p[12][__b];local __cap={};for __i=1,#__ch[5] do local __d=__ch[5][__i];if __d[1]==0 then __cap[__i]=__r[__d[2]] else __cap[__i]=__up[__d[2]] end end;__set(__r,__a,function(...) return __VM(__ch,{...},__cap,...) end)');
  add('VARARG', 'for __i=0,__b-1 do __set(__r,__a+__i,__varargs[__i+1]) end');
  add('VARARGTABLE', '__set(__r,__a,{[__VARARG_TAG]=true,["values"]=__varargs})');
  add('FORPREP', '__set(__r,__a,__get(__r,__a)-__get(__r,__c))');
  add('FORLOOP', 'local __s=__get(__r,__c);local __n=__get(__r,__a)+__s;__set(__r,__a,__n);if (__s>=0 and __n<=__get(__r,__b)) or (__s<0 and __n>=__get(__r,__b)) then __pc=__d end');
  add('TFORPREP', '__set(__r,__a,__get(__r,__a)-__get(__r,__c))');
  add('TFORLOOP', 'local __it=__get(__r,__a);local __st=__get(__r,__a+1);local __ct=__get(__r,__a+2);local __vs={__it(__st,__ct)};__set(__r,__a+2,__vs[1]);if __vs[1]~=nil then for __i=1,__b do __set(__r,__a+2+__i,__vs[__i]) end;__pc=__c end');
  add('NOP', '');
  add('HALT', 'return');
  add('GETUPVAL', '__set(__r,__a,__up[__b] and __up[__b][1])');
  add('SETUPVAL', 'if __up[__b] then __up[__b][1]=__get(__r,__a) end');

  for (let i = dispatch.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [dispatch[i], dispatch[j]] = [dispatch[j], dispatch[i]];
  }
  const dispatchSrc = 'if ' + dispatch.join(' elseif ') + ' else error(string.char(73,110,118,97,108,105,100,32,118,105,114,116,117,97,108,32,105,110,115,116,114,117,99,116,105,111,110),0) end';

  const packed = serializePrototype(prototype, opcodeMap, keys);
  const inverseSBox = new Array(256);
  for (let i = 0; i < 256; i++) inverseSBox[keys.payloadSBox[i]] = i;
  const encodedPayload = encodePayloadAlphabet(packed, keys);
  const integrityHash = calculateHash(prototype, opcodeMap, keys);
  const payloadChecksum = calculatePayloadChecksum(packed, keys);

  const payloadLoader = [
    'local __SBOX_INV=__unpack94(' + luaPackedBlobLiteral(inverseSBox, keys) + ',256)',
    'local __payload=' + luaQuotedStringLiteral(encodedPayload),
    'local __coded=__unpack94(__payload,' + encodeNumberExpression(packed.length, keys) + ')',
    'local __dec={};local __pi=0;local __roll=__PAYLOAD_C',
    'for __i=1,#__coded do local __enc=string.byte(__coded,__i);local __v=string.byte(__SBOX_INV,__enc+1);if __v==nil then error(string.char(73,110,118,97,108,105,100,32,115,98,111,120),0) end;__pi=__pi+1;local __mA=(__PAYLOAD_A+__pi*31)%256;local __mB=__bxor(__PAYLOAD_B,((__pi-1)*17)%256);local __mC=(__roll+__pi*13)%256;__v=__bxor(__bxor(__bxor(__v,__mB),__mA),__mC);__roll=(__enc*33+__roll+__pi)%256;__dec[__pi]=string.char(__v) end',
    'local __raw=table.concat(__dec);local __cur=1',
    'local function __rv()local __v=0;local __s=1;while true do local __b=string.byte(__raw,__cur);if not __b then error(string.char(84,114,117,110,99,97,116,101,100,32,112,97,121,108,111,97,100),0) end;__cur=__cur+1;__v=__v+(__b%128)*__s;if __b<128 then return __v end;__s=__s*128;if __s>9007199254740992 then error(string.char(73,110,118,97,108,105,100,32,105,110,116),0) end end end',
    'local function __rb()local __n=__rv();if __n>#__raw-__cur+1 then error(string.char(73,110,118,97,108,105,100,32,115,116,114),0) end;local __v=string.sub(__raw,__cur,__cur+__n-1);__cur=__cur+__n;return __v end',
    'local function __rp()local __p={__rv(),__rv(),__rv(),__rv()~=0,{},{},{},{},{},{},{},{}};local __uc=__rv();if __uc>65535 then error(string.char(73,110,118,97,108,105,100,32,117,112,118),0) end;for __i=1,__uc do __p[5][__i]={__rv(),__rv()} end;local __ic=__rv();if __ic>1000000 then error(string.char(73,110,118,97,108,105,100,32,105,99),0) end;for __i=1,__ic do local __op=__rv();local __pk=__bitxor(__BYTE_KEY,((__i)*37+__OPKEY)%256);__p[6][__i]=__op;__p[7][__i]=__bitxor(__rv(),__pk);__p[8][__i]=__bitxor(__rv(),__pk);__p[9][__i]=__bitxor(__rv(),__pk);__p[10][__i]=__bitxor(__rv(),__pk) end;local __cc=__rv();if __cc>1000000 then error(string.char(73,110,118,97,108,105,100,32,99,99),0) end;for __i=1,__cc do local __k=__rv();if __k==1 then __p[11][__i]={1,{__rb()}} elseif __k==2 then local __num=tonumber(__rb());if __num==nil then error(string.char(73,110,118,97,108,105,100,32,110,117,109),0) end;__p[11][__i]={2,__num} elseif __k==3 then __p[11][__i]={3,__rv()~=0} elseif __k==0 then __p[11][__i]={0} else error(string.char(73,110,118,97,108,105,100,32,107),0) end end;local __fc=__rv();if __fc>65535 then error(string.char(73,110,118,97,108,105,100,32,102,99),0) end;for __i=1,__fc do __p[12][__i]=__rp() end;return __p end',
    'local __PROGRAM=__rp();if __cur<=#__raw then error(string.char(84,114,97,105,108,105,110,103,32,100,97,116,97),0) end'
  ].join('\n');

  const runtimeSrc = [
    '-- Obfuscator by tdev v1.7 [thodev.site]',
    'local __bxor=function(a,b)local r,p=0,1;while a>0 or b>0 do local x=a%2;local y=b%2;if x~=y then r=r+p end;a=math.floor(a/2);b=math.floor(b/2);p=p*2;if p>9007199254740992 then break end end;return r end',
    'local __alphabet=' + luaQuotedStringLiteral(keys.alphabet),
    'local __lookup={};for __i=1,#__alphabet do __lookup[string.sub(__alphabet,__i,__i)]=__i-1 end',
    'local function __unpack94(__s,__n)if type(__s)~="string" or string.sub(__s,1,3)~="/@@" then error("Invalid blob header",0) end;local __e=string.sub(__s,4);local __blocks=math.ceil(__n/4);if #__e~=(__blocks*5) then error("Invalid blob size",0) end;local __out={};local __made=0;for __p=1,#__e,5 do local __v=0;for __j=0,4 do local __d=__lookup[string.sub(__e,__p+__j,__p+__j)];if __d==nil then error("Invalid blob digit",0) end;__v=__v*94+__d end;if __v>4294967295 then error("Invalid blob word",0) end;local __b1=math.floor(__v/16777216)%256;local __b2=math.floor(__v/65536)%256;local __b3=math.floor(__v/256)%256;local __b4=__v%256;if __made<__n then __made=__made+1;__out[__made]=string.char(__b1) end;if __made<__n then __made=__made+1;__out[__made]=string.char(__b2) end;if __made<__n then __made=__made+1;__out[__made]=string.char(__b3) end;if __made<__n then __made=__made+1;__out[__made]=string.char(__b4) end end;if __made~=__n then error("Invalid blob length",0) end;return table.concat(__out) end',
    'local function __num(__s)local __b=__unpack94(__s,4);return string.byte(__b,1)*16777216+string.byte(__b,2)*65536+string.byte(__b,3)*256+string.byte(__b,4) end',
    'local __KM=__unpack94(' + luaPackedBlobLiteral(createKeyCapsule(keys), keys) + ',11)',
    'local __KS1=string.byte(__KM,1);local __KS2=string.byte(__KM,2);local __KS3=string.byte(__KM,3)',
    'local function __KD(i)local m=(__KS1+i*__KS2+i*i*__KS3+i*29)%256;return __bxor(string.byte(__KM,i+3),m) end',
    'local __KEY_A=__KD(1);local __KEY_B=__KD(2);local __BYTE_KEY=__KD(3);local __OPKEY=__KD(4);local __PAYLOAD_A=__KD(5);local __PAYLOAD_B=__KD(6);local __ROLL_SEED=__KD(7);local __PAYLOAD_C=__KD(8)',
    'local __u32=function(v)return math.floor(tonumber(v) or 0)%4294967296 end',
    'local __bitxor=function(a,b)a=__u32(a);b=__u32(b);local r,p=0,1;for i=1,32 do local x=a%2;local y=b%2;if x~=y then r=r+p end;a=math.floor(a/2);b=math.floor(b/2);p=p*2 end;return r end',
    'local __band=function(a,b)a=__u32(a);b=__u32(b);local r,p=0,1;for i=1,32 do local x=a%2;local y=b%2;if x==1 and y==1 then r=r+p end;a=math.floor(a/2);b=math.floor(b/2);p=p*2 end;return r end',
    'local __bor=function(a,b)a=__u32(a);b=__u32(b);local r,p=0,1;for i=1,32 do local x=a%2;local y=b%2;if x==1 or y==1 then r=r+p end;a=math.floor(a/2);b=math.floor(b/2);p=p*2 end;return r end',
    'local __bitnot=function(a)return 4294967295-__u32(a) end',
    'local __shl=function(a,b)local n=math.floor(tonumber(b) or 0);local v=__u32(a);if n<0 then n=-n;if n>=32 then return 0 end;for i=1,n do v=math.floor(v/2) end;return v end;if n>=32 then return 0 end;for i=1,n do v=(v*2)%4294967296 end;return v end',
    'local __shr=function(a,b)local n=math.floor(tonumber(b) or 0);local v=__u32(a);if n<0 then n=-n;if n>=32 then return 0 end;for i=1,n do v=(v*2)%4294967296 end;return v end;if n>=32 then return 0 end;for i=1,n do v=math.floor(v/2) end;return v end',
    'local __unpack=(table and table.unpack) or unpack',
    'local __pack=function(...)return {["n"]=select(\'#\',...),...} end',
    'local __VARARG_TAG={}',
    'local __env=(getfenv and getfenv(1)) or _G',
    'if type(_G)~="table" then error(string.char(71,108,111,98,97,108,32,101,110,118,32,101,114,114,111,114),0) end',
    'local function __decode(chunks)local o={};for ci=1,#chunks do local p=chunks[ci];for bi=1,#p do local b=string.byte(p,bi);b=__bxor(b,__KEY_B);b=__bxor(b,__KEY_A);o[#o+1]=string.char(b) end end;return table.concat(o) end',
    'local function __read(p,idx)local it=p[11][idx];if not it then return nil end;local k=it[1];if k==1 then return __decode(it[2]) elseif k==2 or k==3 then return it[2] end;return nil end',
    'local function __get(r,idx)local c=r[idx];if c then return c[1] end;return nil end',
    'local function __set(r,idx,v)local c=r[idx];if c then c[1]=v else r[idx]={v} end end',
    'local function __VM(__p,__arguments,__up,...)',
    'local __r={};local __pc=1;local __opcodes={};local __roll=__ROLL_SEED;for __i=1,#__p[6] do local __raw=__p[6][__i];local __key=__bxor(__BYTE_KEY,((__i*53+__OPKEY*7+__roll)%256));__opcodes[__i]=__bxor(__raw,__key);__roll=(__raw+__roll*17+__i)%256 end;local __argCount=select(\'#\',...);local __varargCount=math.max(0,__argCount-__p[1]);local __varargs={["n"]=__varargCount};for __i=1,__varargCount do __varargs[__i]=select(__i+__p[1],...) end;__up=__up or {}',
    'for __i=1,__p[1] do __set(__r,__i+__p[3],__arguments[__i]) end',
    'while true do',
    'local __pcIdx=__pc;local __opRaw=__p[6][__pc];if not __opRaw then return end;__pc=__pc+1',
    'local __op=__opcodes[__pcIdx];local __a=__p[7][__pcIdx] or 0;local __b=__p[8][__pcIdx] or 0;local __c=__p[9][__pcIdx] or 0;local __d=__p[10][__pcIdx] or 0',
    dispatchSrc,
    'end end',
    payloadLoader,
    'local function __hash(p,h)local function add(v)h=(h*33+((v%2147483647)+2147483647)%2147483647)%2147483647 end;add(p[1]);add(p[2]);add(p[3]);add(p[4] and 1 or 0);for i=1,#p[5] do add(p[5][i][1]);add(p[5][i][2]) end;for i=1,#p[6] do add(p[6][i]);add(p[7][i]);add(p[8][i]);add(p[9][i]);add(p[10][i]) end;for i=1,#p[11] do local it=p[11][i];add(it[1]);if it[1]==1 then for pi=1,#it[2] do local pt=it[2][pi];for bi=1,#pt do add(string.byte(pt,bi)) end end elseif it[1]==2 then add(it[2]) elseif it[1]==3 then add(it[2] and 1 or 0) end end;for i=1,#p[12] do h=__hash(p[12][i],h) end;return h end',
    'if __hash(__PROGRAM,5381)~=' + encodeNumberExpression(integrityHash, keys) + ' then error(string.char(66,121,116,101,99,111,100,101,32,105,110,116,101,103,114,105,116,121,32,102,97,105,108,101,100),0) end',
    'local __ph=' + encodeNumberExpression((keys.bytecodeKey * 257 + keys.operandKey * 17 + keys.payloadFirstKey * 31 + keys.payloadSecondKey + keys.payloadRollKey * 43 + keys.rollSeed * 7) % 2147483647, keys) + ';for __i=1,#__raw do __ph=(__ph*65599+string.byte(__raw,__i)+__KEY_A+((__i%251)*__KEY_B))%2147483647 end;if __ph~=' + encodeNumberExpression(payloadChecksum, keys) + ' then error(string.char(80,97,121,108,111,97,100,32,99,104,101,99,107,115,117,109,32,102,97,105,108,101,100),0) end',
    'local function __selfGuard(p,d)d=(d or 0)+1;if d>128 or type(p)~="table" or type(p[1])~="number" or type(p[2])~="number" or type(p[3])~="number" or type(p[5])~="table" or type(p[6])~="table" or type(p[7])~="table" or type(p[8])~="table" or type(p[9])~="table" or type(p[10])~="table" or type(p[11])~="table" or type(p[12])~="table" then error(string.char(82,117,110,116,105,109,101,32,115,116,114,117,99,116,117,114,101,32,99,104,101,99,107,32,102,97,105,108,101,100),0) end;local n=#p[6];if n>1000000 or #p[7]~=n or #p[8]~=n or #p[9]~=n or #p[10]~=n then error(string.char(82,117,110,116,105,109,101,32,97,114,114,97,121,32,99,104,101,99,107,32,102,97,105,108,101,100),0) end;for i=1,n do local op=p[6][i];if type(op)~="number" or op<0 or op>255 then error(string.char(73,110,118,97,108,105,100,32,111,112,99,111,100,101),0) end;for j=7,10 do local v=p[j][i];if type(v)~="number" or v<0 or v>9007199254740991 then error(string.char(73,110,118,97,108,105,100,32,111,112,101,114,97,110,100),0) end end end;for i=1,#p[5] do local u=p[5][i];if type(u)~="table" or type(u[1])~="number" or type(u[2])~="number" or (u[1]~=0 and u[1]~=1) then error(string.char(73,110,118,97,108,105,100,32,117,112,118,97,108,117,101),0) end end;for i=1,#p[11] do local c=p[11][i];if type(c)~="table" or type(c[1])~="number" or c[1]<0 or c[1]>3 then error(string.char(73,110,118,97,108,105,100,32,99,111,110,115,116,97,110,116),0) end end;for i=1,#p[12] do __selfGuard(p[12][i],d) end end',
    '__selfGuard(__PROGRAM)',
    'return __VM(__PROGRAM,{}, {}, ...)'
  ].join('\n').replace(/\r?\n/g, ' ').replace('-- Obfuscator by tdev v1.7 [thodev.site] ', '-- Obfuscator by tdev v1.7 [thodev.site]\n');

  return hideMessages(renameSymbols(runtimeSrc));
}

function hideMessages(src) {
  // Messages đã được mã hóa sẵn thành string.char trong template, không cần xử lý thêm
  return src;
}

function renameSymbols(src) {
  const kw = new Set(['and','break','do','else','elseif','end','false','for','function','if','in','local','nil','not','or','repeat','return','then','true','until','while','continue']);
  const gl = new Set(['_G','_VERSION','assert','collectgarbage','dofile','error','getfenv','getmetatable','ipairs','load','loadfile','loadstring','module','next','pairs','pcall','print','rawequal','rawget','rawset','require','select','setfenv','setmetatable','tonumber','tostring','type','unpack','xpcall','coroutine','debug','io','math','os','package','string','table','warn']);
  const renamed = new Map();
  const used = new Set([...kw, ...gl]);
  function newName() {
    let c;
    do {
      const al = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
      let s = '';
      for (let i = 0; i < 10; i++) s += al[randomInteger(0, al.length - 1)];
      c = '_' + s;
    } while (used.has(c));
    used.add(c);
    return c;
  }
  function prevNonWS(t, i) {
    i -= 1;
    while (i >= 0 && /\s/.test(t[i])) i -= 1;
    return i;
  }
  let out = '', pos = 0;
  while (pos < src.length) {
    const ch = src[pos];
    if (ch === "'" || ch === '"') {
      const q = ch;
      out += ch;
      pos += 1;
      while (pos < src.length) {
        const cur = src[pos];
        out += cur;
        pos += 1;
        if (cur === '\\' && pos < src.length) { out += src[pos]; pos += 1; }
        else if (cur === q) break;
      }
      continue;
    }
    if (ch === '-' && src[pos + 1] === '-') {
      const lb = src.slice(pos + 2).match(/^\[(=*)\[/);
      if (lb) {
        const close = ']' + lb[1] + ']';
        const cs = pos + 2 + lb[0].length;
        const cp = src.indexOf(close, cs);
        const ep = cp < 0 ? src.length : cp + close.length;
        out += src.slice(pos, ep);
        pos = ep;
      } else {
        const nl = src.indexOf('\n', pos);
        const ep = nl < 0 ? src.length : nl;
        out += src.slice(pos, ep);
        pos = ep;
      }
      continue;
    }
    if (ch === '[') {
      const lb = src.slice(pos).match(/^\[(=*)\[/);
      if (lb) {
        const close = ']' + lb[1] + ']';
        const cs = pos + lb[0].length;
        const cp = src.indexOf(close, cs);
        const ep = cp < 0 ? src.length : cp + close.length;
        out += src.slice(pos, ep);
        pos = ep;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const sp = pos;
      pos += 1;
      while (pos < src.length && /[A-Za-z0-9_]/.test(src[pos])) pos += 1;
      const id = src.slice(sp, pos);
      const pi = prevNonWS(src, sp);
      const pc = pi >= 0 ? src[pi] : '';
      const isProp = pc === ':' || (pc === '.' && src[pi - 1] !== '.');
      if (kw.has(id) || gl.has(id) || isProp) out += id;
      else {
        if (!renamed.has(id)) renamed.set(id, newName());
        out += renamed.get(id);
      }
      continue;
    }
    out += ch;
    pos += 1;
  }
  return out;
}

// ============================================================
// PIPELINE
// ============================================================
export function obfuscateLua(source) {
  const tokens = tokenizeLua(source);
  const parser = new LuaParser(tokens);
  const ast = parser.parse();
  const compiler = new LuaBytecodeCompiler();
  for (const stmt of ast.body) compiler.compileStmt(stmt);
  const prototype = compiler.compileFunction();
  randomizeRegisterLayout(prototype);
  const opcodeMap = createRandomOpcodeMap();
  const keys = {
    firstKey: randomInteger(1, 255),
    secondKey: randomInteger(1, 255),
    bytecodeKey: randomInteger(1, 255),
    operandKey: randomInteger(1, 255),
    payloadFirstKey: randomInteger(1, 255),
    payloadSecondKey: randomInteger(1, 255),
    rollSeed: randomInteger(1, 255),
    payloadRollKey: randomInteger(1, 255),
    payloadSBox: createPayloadSBox(),
    alphabet: createPayloadAlphabet()
  };
  return generateLuaRuntime(prototype, opcodeMap, keys);
}
