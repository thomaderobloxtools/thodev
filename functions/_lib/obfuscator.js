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
  // Chuỗi trong pipeline là byte-string từ lexer (mã 0-255) — charCodeAt là đúng;
  // dùng cho fold '#' (byte length) và hằng số number (ASCII)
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
    const m = raw.match(/^0[xX]([0-9a-fA-F]+\.?[0-9a-fA-F]*|\.[0-9a-fA-F]+)[pP]([+-]?\d+)$/);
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
    let prevLine = this.current().line;
    const open = ['(', '[', '{', '<'];
    const close = [')', ']', '}', '>'];

    while (this.current().type !== 'EOF' && count < 10000) {
      const token = this.current();
      const value = token.value;
      count++;

      if (depth === 0) {
        if (token.type === 'OP' && [',', ')', '=', ';'].includes(value)) break;
        if (token.type === 'KEYWORD' && !['nil', 'true', 'false'].includes(value)) break;
        // FIX bản cũ: annotation kiểu trả về nuốt cả câu lệnh kế tiếp khi lệ dòng
        // (vd "local f(): number\n  self.hp -= x"). Identifier/number/string mở
        // đầu dòng mới = ranh giới kiểu; toán tử nối kiểu ('->','|','&','?','.')
        // trên dòng mới thì kiểu vẫn tiếp tục.
        if (token.line > prevLine && ['IDENTIFIER', 'STRING', 'NUMBER'].includes(token.type)
            && !['|', '&', '?', '->', '.'].includes(value)) break;
      }

      if (token.type === 'OP' && open.includes(value)) {
        depth++;
        this.advance();
        prevLine = token.line;
        continue;
      }

      if (token.type === 'OP' && value === '>>' && depth >= 2) {
        depth -= 2;
        this.advance();
        prevLine = token.line;
        continue;
      }

      if (token.type === 'OP' && close.includes(value)) {
        if (depth === 0) break;
        depth--;
        this.advance();
        prevLine = token.line;
        continue;
      }

      this.advance();
      prevLine = token.line;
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
          if (depth === 0 && (v === ';' || (this.current().type === 'KEYWORD' && !['nil','true','false'].includes(v)) || (this.current().line > token.line && !['|','&','.','<','>'].includes(v)))) break;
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
          if (depth === 0 && (v === ';' || (this.current().type === 'KEYWORD' && !['nil','true','false'].includes(v)) || (this.current().line > token.line && !['|','&','.',',','?','<','>'].includes(v)))) break;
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
    let result;
    if (token.type === 'KEYWORD' && token.value === 'if') result = this.parseIfExpression();
    else if (this.match('nil')) result = { type: 'Nil', token };
    else if (this.match('true')) result = { type: 'Boolean', value: true, token };
    else if (this.match('false')) result = { type: 'Boolean', value: false, token };
    else if (token.type === 'NUMBER') { this.advance(); result = { type: 'Number', value: token.value, raw: token.raw, token }; }
    else if (token.type === 'STRING') { this.advance(); result = { type: 'String', value: token.value, token }; }
    else if (this.match('function')) {
      this.skipGenericsIfAny();
      result = this.parseFunctionBody(false);
    }
    else if (this.check('{')) result = this.parseTableConstructor();
    else if (this.check('...')) { this.advance(); result = { type: 'Vararg', token }; }
    else result = this.parsePrefixExpression();
    // Cast '::' bó chặt vào biểu thức đơn, dùng skipTypeUnion (bản skipType đầy
    // đủ sẽ nuốt cả phần còn lại của file vì không dừng ở identifier)
    while (this.check('::')) {
      this.advance();
      this.skipTypeUnion();
    }
    return result;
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
function isExactIntOp(lv, rv) {
  return typeof lv === 'number' && typeof rv === 'number' &&
    Number.isSafeInteger(lv) && Number.isSafeInteger(rv);
}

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
      // FIX bản cũ: fold '//', '%', '^' cho số lớn hơn 2^53 sai khác Lua (thì
      // phần nguyên/thương mất chính xác double). Chỉ fold khi toán hạng safe-integer,
      // thương trung gian và kết quả vẫn nằm trong vùng chính xác — nếu không
      // giữ lại cho runtime.
      case '//': if (isExactIntOp(lv, rv) && rv !== 0) { const q = Math.floor(lv / rv); if (Math.abs(q) <= 9007199254740991) res = q; } break;
      case '%': if (isExactIntOp(lv, rv) && rv !== 0) { const q = Math.floor(lv / rv); if (Math.abs(q) <= 9007199254740991 && Math.abs(q * rv) <= 9007199254740991) { const m = lv - q * rv; if (Math.abs(m) <= 9007199254740991) res = m; } } break;
      case '^': if (isExactIntOp(lv, rv) && Math.abs(rv) <= 62) { const p = Math.pow(lv, rv); if (Math.abs(p) <= 9007199254740991) res = p; } break;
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
  'SETUPVAL','JMPIF','JMPIFNOT','BAND','BOR','BXOR','SHL','SHR','BNOT','SETLIST',
  'GHOST_MIX','GHOST_FOLD','GHOST_ROUTE','NEWBOX'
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
  GETUPVAL:['a'], SETUPVAL:['a'], SETLIST:['a','c'], NEWBOX:['a'],
  GHOST_MIX:['a','b','c'], GHOST_FOLD:['a','b','c'], GHOST_ROUTE:['a','b']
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
    this.freshRegs = new Set();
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
    // Local khai báo trong thân vòng lặp được tái sử dụng box mỗi lần lặp —
    // đánh dấu để CLOSURE chụp bản sao (đúng semantics per-iteration của Lua)
    if (this.loopStack.length > 0) this.freshRegs.add(r);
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

  // Biến thể ghi THẲNG vào dãy targets đã đặt trước (dùng cho Local)
  compileExpressionListInto(expressions, wantedCount, targets) {
    const n = expressions.length;
    for (let i = 0; i < n; i++) {
      const expression = expressions[i];
      const isLast = i === n - 1;
      const remaining = Math.max(0, wantedCount - i);
      if (isLast && (expression.type === 'Call' || expression.type === 'MethodCall')) {
        this.compileCall(expression, wantedCount - i, targets[i]);
      } else if (isLast && expression.type === 'Vararg' && remaining > 1) {
        this.emit('VARARG', targets[i], remaining);
      } else {
        const register = this.compileExpr(expression);
        this.emit('MOVE', targets[i], register);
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
      // FIX bản cũ: chụp ảnh (snapshot) object vào register riêng TRƯỚC khi phần
      // gán bắt đầu chạy — nhiều lệnh gán trên một dòng dùng lại tên biến thì
      // bảng/key phải giữ giá trị cũ như Lua thật, không đọc lại register sống.
      const rawObject = this.compileExpr(target.object);
      const o = this.alloc();
      this.emit('MOVE', o, rawObject);
      const k = this.alloc();
      this.emit('LOADK', k, this.addConstant('String', target.key));
      return { kind: 'table', objectRegister: o, keyRegister: k };
    }
    if (target.type === 'Index') {
      const rawObject = this.compileExpr(target.object);
      const o = this.alloc();
      this.emit('MOVE', o, rawObject);
      const rawKey = this.compileExpr(target.key);
      const k = this.alloc();
      this.emit('MOVE', k, rawKey);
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
        if (this.loopStack.length > 0) this.freshRegs.add(r); // local trong thân loop → fresh capture (copy tại closure)
        return r;
      });
      const filledThrough = this.compileExpressionListInto(s.values || [], s.names.length, lrs);
      for (let i = 0; i < s.names.length; i++) {
        this.locals.push({ name: s.names[i], register: lrs[i], depth: this.scopeDepth });
        if (i > filledThrough) this.emit('LOADNIL', lrs[i]);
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
      this.freshRegs.add(ctrl); // biến điều khiển lặp lại mỗi vòng → fresh capture (copy tại closure)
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
        this.freshRegs.add(reg); // biến điều khiển generic-for → fresh capture (copy tại closure)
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
    const soa = { opcodes: [], regA: [], regB: [], regC: [], regD: [], regE: [], regF: [], regG: [], regH: [] };
    for (const ins of this.code) {
      soa.opcodes.push(ins.name);
      soa.regA.push(ins.a);
      soa.regB.push(ins.b);
      soa.regC.push(ins.c);
      soa.regD.push(ins.d);
      soa.regE.push(0);
      soa.regF.push(0);
      soa.regG.push(0);
      soa.regH.push(0);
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
// ============================================================
// PASS: REGISTER LAYOUT SHUFFLE — đổi số hiệu mọi register qua union-find,
// param pinned, khối di động xáo trộn vị trí. Mở rộng cho 8 trường SoA
// (regA..regH) phục vụ lệnh ghép (superoperator).
// ============================================================
const PC_MODIFYING_OPS = new Set([
  'JMP', 'JMPIF', 'JMPIFNOT', 'TEST', 'TESTSET',
  'FORLOOP', 'TFORLOOP', 'RETURN', 'RETURNVAR', 'RETURNMULTI', 'HALT'
]);

// Không được làm THÀNH PHẦN THỨ 2 của cặp ghép: nhảy LÙI bỏ qua phần tử 2
// (sai vòng lặp). Nhảy tới/TEST vẫn an toàn ở vị trí 2.
const BACKWARD_JUMP_OPS = new Set(['JMP', 'JMPIF', 'JMPIFNOT', 'FORLOOP', 'TFORLOOP']);

const FUSABLE_OPS = new Set([
  'LOADK', 'MOVE', 'LOADNIL', 'LOADBOOL', 'ADD', 'SUB', 'MUL', 'DIV', 'IDIV', 'MOD', 'POW',
  'UNM', 'CONCAT', 'LEN', 'NOT', 'EQ', 'NEQ', 'LT', 'LE', 'GT', 'GE',
  'BAND', 'BOR', 'BXOR', 'SHL', 'SHR', 'BNOT', 'GETGLOBAL', 'SETGLOBAL', 'GETTABLE', 'SETTABLE',
  'NEWTABLE', 'SELF', 'VARARG', 'VARARGTABLE', 'SETLIST', 'FORPREP', 'GETUPVAL', 'SETUPVAL',
  'GHOST_MIX', 'GHOST_FOLD'
]);

function randomizeRegisterLayout(p) {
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
// PASS: SUPEROPERATOR FUSION — ghép cặp lệnh liền kề thành MỘT opcode mới
// với 8 trường (A..D của lệnh 1, E..H của lệnh 2). Bytecode không còn
// tương ứng 1:1 với ngữ nghĩa; dispatch giảm nửa; mọi bảng deobf viết
// theo opcode chuẩn của các obfuscator khác đều vô dụng.
// Chạy TRƯỚC junk-injection để junk không chèn giữa cặp đã ghép.
// ============================================================
function buildJumpTargetSet(p) {
  const targets = new Set([1]);
  const soa = p.soa;
  for (let i = 0; i < soa.opcodes.length; i++) {
    const name = soa.opcodes[i];
    if (name === 'JMP') targets.add(soa.regA[i]);
    else if (name === 'JMPIF' || name === 'JMPIFNOT') targets.add(soa.regB[i]);
    else if (name === 'FORLOOP') targets.add(soa.regD[i]);
    else if (name === 'TFORLOOP') targets.add(soa.regC[i]);
  }
  return targets;
}

function createFusionRegistry() {
  return { types: [], pairCache: new Map(), fieldMap: {} };
}

function fuseSuperops(p, registry, options = {}) {
  const density = options.density !== undefined ? options.density : 0.28;
  const maxTypes = options.maxTypes !== undefined ? options.maxTypes : 88;
  fusePrototype(p, registry, density, maxTypes);
  return registry;
}

function fusePrototype(p, registry, density, maxTypes) {
  const soa = p.soa;
  const n = soa.opcodes.length;
  if (n >= 2) {
    const targets = buildJumpTargetSet(p);
    const opcodes = [], rA = [], rB = [], rC = [], rD = [], rE = [], rF = [], rG = [], rH = [];
    const oldToNew = new Map();
    let fusedCount = 0;
    const fusionBudget = Math.max(2, Math.floor(n * 0.3));
    let i = 0;
    while (i < n) {
      const oldIdx = i + 1;
      const canFuse =
        i + 1 < n &&
        fusedCount < fusionBudget &&
        !targets.has(oldIdx + 1) &&
        FUSABLE_OPS.has(soa.opcodes[i]) &&
        FUSABLE_OPS.has(soa.opcodes[i + 1]) &&
        !BACKWARD_JUMP_OPS.has(soa.opcodes[i + 1]) &&
        randomInteger(1, 100) <= Math.round(density * 100);

      if (canFuse) {
        const op1 = soa.opcodes[i], op2 = soa.opcodes[i + 1];
        const pairKey = op1 + '|' + op2;
        let typeName = registry.pairCache.get(pairKey);
        if (!typeName && registry.types.length < maxTypes) {
          typeName = 'FUSE' + registry.types.length;
          const slotOf = f => 'efgh'['abcd'.indexOf(f)];
          // fieldMap[type] = danh sách slot của FUSE mang GIÁ TRỊ REGISTER — dùng
          // cho kiểm tra biên register ở runtime. Trường đặc biệt (index hằng số,
          // đích nhảy) được kiểm riêng theo op1/op2.
          const fm = [
            ...(OP_FIELD_MAP[op1] || []),
            ...(OP_FIELD_MAP[op2] || []).map(slotOf)
          ];
          registry.types.push({ name: typeName, first: op1, second: op2, fieldMap: fm });
          registry.pairCache.set(pairKey, typeName);
          if (!registry.fuseByName) registry.fuseByName = {};
          registry.fuseByName[typeName] = registry.types[registry.types.length - 1];
        }
        if (typeName) {
          const t = registry.types.find(x => x.name === typeName);
          registry.fieldMap[typeName] = t.fieldMap;
          // A..D giữ nguyên 4 trường lệnh 1; E..H giữ nguyên 4 trường lệnh 2.
          opcodes.push(typeName);
          rA.push(soa.regA[i]); rB.push(soa.regB[i]);
          rC.push(soa.regC[i]); rD.push(soa.regD[i]);
          rE.push(soa.regA[i + 1]); rF.push(soa.regB[i + 1]);
          rG.push(soa.regC[i + 1]); rH.push(soa.regD[i + 1]);
          oldToNew.set(oldIdx, opcodes.length);
          oldToNew.set(oldIdx + 1, opcodes.length);
          fusedCount++;
          i += 2;
          continue;
        }
      }
      opcodes.push(soa.opcodes[i]);
      rA.push(soa.regA[i]); rB.push(soa.regB[i]); rC.push(soa.regC[i]); rD.push(soa.regD[i]);
      rE.push(0); rF.push(0); rG.push(0); rH.push(0);
      oldToNew.set(oldIdx, opcodes.length);
      i += 1;
    }
    soa.opcodes = opcodes;
    soa.regA = rA; soa.regB = rB; soa.regC = rC; soa.regD = rD;
    soa.regE = rE; soa.regF = rF; soa.regG = rG; soa.regH = rH;
    remapJumpTargets(soa, oldToNew, opcodes.length + 1);
  }
  for (const child of p.functions) fusePrototype(child, registry, density, maxTypes);
}

// Đích nhảy cũ (đánh số trên dãy lệnh trước fusion) → chỉ số mới.
// Đích trỏ vào thành phần thứ 2 của cặp ghép thì không tồn tại (đã loại khi ghép).
function remapJumpTargets(soa, oldToNew, sentinel) {
  for (let i = 0; i < soa.opcodes.length; i++) {
    const name = soa.opcodes[i];
    const hit = f => {
      const t = soa[f][i];
      if (!t) return;
      soa[f][i] = oldToNew.get(t) !== undefined ? oldToNew.get(t) : sentinel;
    };
    if (name === 'JMP') hit('regA');
    else if (name === 'JMPIF' || name === 'JMPIFNOT') hit('regB');
    else if (name === 'FORLOOP') hit('regD');
    else if (name === 'TFORLOOP') hit('regC');
  }
}

// ============================================================
// JUNK CODE v2 — 18 họ rác, chuỗi phụ thuộc (reg rác nuôi reg rác khác),
// bảng rác dùng chung, khối chết sau vị từ mờ (opaque predicate),
// global rác riêng mỗi prototype. Voxel rác khó lọc hơn hẳn bản 5 loại.
// Chạy SAU fusion (nhận biết cặp FUSE để không chèn giữa) và sau layout.
// ============================================================
function injectJunkCode(p) {
  injectJunkPrototype(p, null);
  return p;
}

function injectJunkPrototype(p, sharedState) {
  const state = sharedState || { decoyGlobals: 0 };
  const soa = p.soa;
  const n = soa.opcodes.length;
  const maxJunk = Math.min(Math.floor(n * 0.34) + 18, 12000);

  // Cấp phát toàn bộ register rác MỘT LẦN, không chồng lấn:
  // bảng rác + 2 register key + 1 base cho SELF, rồi mới tới pool chung.
  const jtReg = p.maxRegister + 1;
  const keyReg1 = p.maxRegister + 2;
  const keyReg2 = p.maxRegister + 3;
  p.maxRegister += 3;
  const rj = [];
  const junkRegCount = randomInteger(3, 5);
  for (let k = 0; k < junkRegCount; k++) rj.push(p.maxRegister + 1 + k);
  p.maxRegister += junkRegCount;
  const R = () => rj[randomInteger(0, rj.length - 1)];

  // Hằng số rác: số + chuỗi + bool, thêm vào pool constants của prototype
  const junkNumIdx = [], junkStrIdx = [], junkBoolIdx = [];
  const junkNumCount = Math.min(24, Math.max(4, Math.floor(n / 24)) + randomInteger(3, 8));
  for (let k = 0; k < junkNumCount; k++) {
    p.constants.push({ type: 'Number', value: randomInteger(1, 999983) });
    junkNumIdx.push(p.constants.length);
  }
  const junkStrCount = randomInteger(2, 6);
  const junkStrPool = ['aux', 'buf', 'tmp', 'ix', 'seg', 'vec', 'node', 'link', 'path', 'stat', 'cnt', 'tag'];
  for (let k = 0; k < junkStrCount; k++) {
    let s = '';
    const len = randomInteger(3, 10);
    for (let z = 0; z < len; z++) s += junkStrPool[randomInteger(0, junkStrPool.length - 1)] + randomInteger(0, 9);
    p.constants.push({ type: 'String', value: s });
    junkStrIdx.push(p.constants.length);
  }
  for (let k = 0; k < randomInteger(1, 3); k++) {
    p.constants.push({ type: 'Boolean', value: randomInteger(0, 1) === 1 });
    junkBoolIdx.push(p.constants.length);
  }
  const pickNum = () => junkNumIdx[randomInteger(0, junkNumIdx.length - 1)];
  const pickStr = () => junkStrIdx[randomInteger(0, junkStrIdx.length - 1)];

  const I = (name, a, b, c, d) => ({ name, a: a || 0, b: b || 0, c: c || 0, d: d || 0 });

  const jtKeyIdx = [];
  for (let k = 0; k < randomInteger(3, 5); k++) {
    p.constants.push({ type: 'Number', value: randomInteger(3, 96) });
    jtKeyIdx.push(p.constants.length);
  }
  const prologue = [I('NEWTABLE', jtReg)];
  for (let k = 0; k < jtKeyIdx.length; k++) {
    prologue.push(I('LOADK', keyReg1, jtKeyIdx[k]));
    prologue.push(I('LOADK', R(), pickNum()));
    prologue.push(I('SETTABLE', jtReg, keyReg1, R()));
  }

  // Global rác riêng cho prototype này
  state.decoyGlobals += 1;
  const decoyName = '__tdx_' + randomInteger(100000, 999999) + '_' + state.decoyGlobals;
  p.constants.push({ type: 'String', value: decoyName });
  const decoyIdx = p.constants.length;

  // Sinh MỘT khối rác — trả về mảng lệnh. Mọi nhóm đều tự init register trước
  // khi đọc, và nhiều nhóm đọc kết quả nhóm trước (chuỗi phụ thuộc).
  const makeJunk = () => {
    const kind = randomInteger(0, 17);
    const a1 = R(), a2 = R();
    switch (kind) {
      case 0: return [I('NOP')];
      case 1: return [I('LOADNIL', a1)];
      case 2: return randomInteger(0, 1) === 0
        ? [I('MOVE', a1, a2)]
        : [I('MOVE', a2, a1)];
      case 3: return [I('LOADK', a1, pickNum())];
      case 4: return [I('LOADK', a1, pickNum()), I('LOADK', a2, pickNum()),
        randomInteger(0, 1) === 0 ? I('ADD', a1, a1, a2) : I('SUB', a2, a2, a1)];
      case 5: return [I('LOADK', a1, pickNum()), I('LOADK', a2, pickNum()),
        randomInteger(0, 1) === 0 ? I('MUL', a2, a2, a1) : I('DIV', a2, a2, a1)];
      case 6: return [I('LOADK', a1, pickStr()), I('LOADK', a2, pickStr()), I('CONCAT', a1, a1, a2)];
      case 7: return [I('LOADK', a2, pickStr()), I('LEN', a1, a2)];
      case 8: return [I('LOADBOOL', a1, randomInteger(0, 1)), I('NOT', a2, a1)];
      case 9: return [I('LOADK', a1, pickNum()), I('UNM', a1, a1), randomInteger(0, 1) === 0 ? I('UNM', a1, a1) : I('NOT', a1, a1)];
      case 10: return [I('GETTABLE', a1, jtReg, keyReg1),
        I('LOADK', keyReg2, jtKeyIdx[randomInteger(0, jtKeyIdx.length - 1)]),
        I('SETTABLE', jtReg, keyReg2, a1)];
      case 11: return [I('LOADK', a1, pickNum()), I('LOADK', a2, pickNum()),
        randomInteger(0, 2) === 0 ? I('BAND', a2, a2, a1) : randomInteger(0, 1) === 0 ? I('BOR', a2, a2, a1) : I('BXOR', a2, a2, a1)];
      case 12: return [I('LOADK', a1, pickNum()), I('LOADK', a2, randomInteger(1, 3)),
        randomInteger(0, 1) === 0 ? I('SHL', a2, a1, a2) : I('SHR', a2, a1, a2)];
      case 13: return [I('LOADK', a1, pickNum()), I('LOADK', a2, pickNum()),
        randomInteger(0, 1) === 0 ? I('GHOST_MIX', a1, a1, a2) : I('GHOST_FOLD', a1, a1, a2)];
      case 14: {
        // vị từ mờ đọc từ bảng rác → mọi phép toán đều nil-safe (không compare)
        const key = keyReg1;
        const blk = [];
        const bodyLen = randomInteger(1, 3);
        blk.push(I('GETTABLE', a1, jtReg, key));
        blk.push(I('LOADK', a2, pickNum()));
        blk.push(I('NOT', a2, a1)); // nil-safe
        blk.push(I('NOT', a1, a1));
        for (let z = 0; z < bodyLen; z++) blk.push(I('LOADK', R(), pickNum()));
        blk.push(I('MOVE', a1, a2));
        return blk;
      }
      case 15: return [I('GETGLOBAL', a1, decoyIdx), randomInteger(0, 1) === 0 ? I('SETGLOBAL', a1, decoyIdx) : I('MOVE', a2, a1)];
      case 16: return [I('LOADK', a1, pickStr()), I('SELF', keyReg1, jtReg, a1), I('LOADK', a1, pickNum()), I('SETTABLE', jtReg, keyReg2, a1)];
      default: return [I('LOADBOOL', a1, randomInteger(0, 1)),
        randomInteger(0, 1) === 0 ? I('EQ', a2, a1, a1) : I('NEQ', a2, a1, a1)];
    }
  };

  // Đếm số slot FUSE (không chèn vào slot đầu của cặp ghép)
  const fusedNames = new Set();
  for (let i = 0; i < n; i++) if (soa.opcodes[i].indexOf('FUSE') === 0) fusedNames.add(i);

  const opcodes = [], rA = [], rB = [], rC = [], rD = [], rE = [], rF = [], rG = [], rH = [];
  const junkBefore = new Array(n + 1).fill(0);
  const push = inst => {
    opcodes.push(inst.name); rA.push(inst.a); rB.push(inst.b); rC.push(inst.c); rD.push(inst.d);
    rE.push(0); rF.push(0); rG.push(0); rH.push(0);
  };
  const pushReal = i => {
    opcodes.push(soa.opcodes[i]);
    rA.push(soa.regA[i]); rB.push(soa.regB[i]); rC.push(soa.regC[i]); rD.push(soa.regD[i]);
    rE.push(soa.regE[i] || 0); rF.push(soa.regF[i] || 0); rG.push(soa.regG[i] || 0); rH.push(soa.regH[i] || 0);
  };

  const leading = randomInteger(2, 5);
  let inserted = leading;
  for (let z = 0; z < leading; z++) push(I('NOP'));
  for (const inst of prologue) { push(inst); inserted++; }
  junkBefore[0] = inserted;

  // pending chèn sau slot i (không chèn trước slot 0 vì prologue phải chạy đầu)
  for (let i = 0; i < n; i++) {
    if (i > 0 && inserted < maxJunk && !fusedNames.has(i) && randomInteger(0, 99) < 18) {
      const j = makeJunk();
      const group = Array.isArray(j) ? j : j.blk;
      for (const inst of group) { push(inst); inserted++; }
    }
    junkBefore[i] = inserted;
    pushReal(i);
  }
  junkBefore[n] = inserted;
  const trailing = randomInteger(2, 4);
  for (let z = 0; z < trailing; z++) push(I('NOP'));
  const totalSlots = opcodes.length;

  soa.opcodes = opcodes;
  soa.regA = rA; soa.regB = rB; soa.regC = rC; soa.regD = rD;
  soa.regE = rE; soa.regF = rF; soa.regG = rG; soa.regH = rH;

  // Remap đích nhảy: lệnh thật thứ i (0-based, dãy cũ) giờ ở slot 1-based
  // = junkBefore[i] + 1 (junkBefore tính cả junk đầu + prologue).
  const sentinel = totalSlots + 1;
  for (let i = 0; i < n; i++) {
    const newIdx = i + junkBefore[i];
    const name = soa.opcodes[newIdx];
    const hit = f => {
      const t = soa[f][newIdx];
      if (t === undefined || t === 0) return;
      soa[f][newIdx] = (t >= 1 && t <= n) ? t + junkBefore[t - 1] : sentinel;
    };
    if (name === 'JMP') hit('regA');
    else if (name === 'JMPIF' || name === 'JMPIFNOT') hit('regB');
    else if (name === 'FORLOOP') hit('regD');
    else if (name === 'TFORLOOP') hit('regC');
  }

  for (const child of p.functions) injectJunkPrototype(child, state);
}

// ============================================================
// DECOY PROTOTYPES — hàm con giả được biên dịch THẬT từ snippet rác
// (có logic nội bộ hợp lệ) rồi gắn vào cây con. Không CLOSURE nào tham
// chiếu nên không bao giờ parse lúc chạy: bloat payload, đánh lạc hướng
// phân tích tĩnh, vẫn qua mọi bước kiểm tra cấu trúc của runtime.
// ============================================================
const DECOY_SNIPPETS = [
  { tpl: 'local _buf = {};local _n = 0;for _i = 1, 8 do _n = (_n + _i * __SEED) % 251;_buf[_i] = _n;end;local _acc = 0;for _i = 1, 8 do _acc = _acc + _buf[_i];end;return _acc % 97', vars: [] },
  { tpl: 'local function _mix(_a, _b)local _r = (_a * 31 + _b * 17) % 65521;return _r;end;local _v = _mix(__SEED, 7919);local _w = {};for _i = 1, 5 do _w[_i] = _mix(_v, _i);_v = _w[_i];end;return #tostring(_v)', vars: [] },
  { tpl: 'local _t = {mode = "aux", level = __SEED % 9};local _out = "";for _k, _val in pairs(_t) do _out = _out .. tostring(_val);end;return #_out', vars: [] },
  { tpl: 'local _s = "payload-segment";local _sum = 0;for _i = 1, #_s do _sum = (_sum + string.byte(_s, _i) * _i) % 100003;end;local _m = {};setmetatable(_m, {__index = _t2});return _sum', vars: [] },
  { tpl: 'local _q = {4, 2, 7, 1, 9};table.sort(_q);local _med = _q[3];local _f = function(_x) return _x * _med - 3;end;return _f(__SEED) % 41', vars: [] },
  { tpl: 'local _c = 0;local _i = 1;while _i < 24 do _i = _i * 2;_c = _c + 1;end;if _c > 3 then return _c * __SEED % 13 else return _c end', vars: [] }
];

function buildDecoyPrototypes(root, count) {
  let built = 0;
  const attachTo = p => {
    const extra = randomInteger(0, 2);
    for (let k = 0; k < extra && built < count; k++) {
      const snip = DECOY_SNIPPETS[randomInteger(0, DECOY_SNIPPETS.length - 1)];
      const src = snip.tpl
        .replace(/__SEED/g, () => String(randomInteger(11, 997)))
        .replace(/_t2/g, () => randomInteger(0, 1) === 0 ? '{}' : 'nil');
      try {
        const tokens = tokenizeLua(src);
        const parser = new LuaParser(tokens);
        const ast = parser.parse();
        const comp = new LuaBytecodeCompiler();
        for (const stmt of ast.body) comp.compileStmt(stmt);
        const proto = comp.compileFunction();
        randomizeRegisterLayout(proto);
        injectJunkPrototype(proto, null);
        p.functions.push(proto);
        built++;
      } catch (e) { /* snippet nào lỗi thì bỏ qua, không ảnh hưởng build chính */ }
    }
    for (const child of p.functions) {
      if (built < count) attachTo(child);
    }
  };
  attachTo(root);
  return built;
}
// ============================================================
// CIPHER CORE v3 — ARX-4W
// Vá lỗ hỏng số 1 của bản cũ: keystream chỉ 2 half-round. Bản v3 chạy
// 12 half-round (6 vòng đôi) + feed-forward whitening + counter/nonce
// trộn sâu vào trạng thái + hoán vị quay (rotation) và hằng số vòng
// SINH NGẪU NHIÊN THEO TỪNG BUILD → không còn fingerprint cố định.
// Mọi phép tính đều Neo-float (giá trị nguyên < 2^53) để JS và Lua cho
// kết quả bit-đúng giống nhau trên mọi build (Luau/LuaJIT/5.1-5.4).
// ============================================================
function u32(x) { return x >>> 0; }
function bx32(a, b) { return (u32(a) ^ u32(b)) >>> 0; }
function add32(a, b) { return (a + b) >>> 0; }
function rotl32(x, n) {
  x = u32(x); n = ((n % 32) + 32) % 32;
  if (n === 0) return x;
  return u32((x << n) | (x >>> (32 - n)));
}
function mod32(x) { return ((x % 4294967296) + 4294967296) % 4294967296; }

// Lịch khóa: 12 byte Capsule → trạng thái 512-bit (K, RC, rotations, hệ số
// diffusion). Đối tác Lua sinh code tương ứng nằm ở phần runtime-generator.
function makeStreamKeys(keys) {
  const k = keys;
  const M = 4294967296;
  const K0 = mod32(k.payloadFirstKey + k.payloadSecondKey * 7919 + 13);
  const K1 = mod32(k.operandKey * 104729 + k.payloadFirstKey * 227 + 5);
  const K2 = mod32(k.payloadSecondKey * 3571 + k.rollSeed * 101 + 3);
  const K3 = mod32(k.payloadFirstKey * k.payloadSecondKey + k.rollSeed * k.rollSeed + 9973);
  const RC = [
    mod32(k.firstKey * 40503 + k.kTen * 60737 + 1013904223),
    mod32(k.secondKey * 2246822519 % M + k.kEleven * 461817 + 1997),
    mod32(k.bytecodeKey * 3266489917 % M + k.kTwelve * 69069 + 668265263),
    mod32(k.flowKeyA * 597399067 + k.flowKeyB * 234521 + 951274213)
  ];
  const r1 = 4 + (k.kTen % 26);
  const r2 = 4 + (k.kEleven % 26);
  const r3 = 4 + (k.kTwelve % 26);
  const dseed = (k.firstKey * 131 + k.secondKey * 61 + k.bytecodeKey * 29 + k.operandKey * 17 + 7) % 65537;
  return {
    K0, K1, K2, K3, RC, r1, r2, r3, dseed,
    keyA: k.firstKey,
    keyB: k.secondKey,
    c1: 3 + 2 * (k.rollSeed % 4),          // 3,5,7,9
    c2: 29 + 2 * (k.kTen % 28),            // 29..83 lẻ
    P1: 11 + 2 * (k.kEleven % 7),          // hệ số chain, lẻ
    P2: 13 + 2 * (k.kTwelve % 9),
    P3: 17 + 2 * (k.kTen % 11),
    counterMul: 65579,
    nonceMul: 2654435761 % M
  };
}

// Một nửa vòng ARX (4 từ, 2 phép quay) — đối xứng với __arxhalf phía Lua
function arxHalfJS(x, rcA, rcB, rotA, rotB) {
  x[0] = add32(x[0], add32(x[1], rcA));
  x[3] = rotl32(bx32(x[3], x[0]), rotA);
  x[2] = add32(x[2], add32(x[3], rcB));
  x[1] = rotl32(bx32(x[1], x[2]), rotB);
}

// 16 byte keystream cho block thứ `blockIndex` (poison bắt đầu = 0, chỉ bị
// dịch chuyển khi probe mềm phát hiện can thiệp lúc runtime)
function arxKeystreamBlock(stream, blockIndex, poison) {
  const M = 4294967296;
  const mix = mod32(blockIndex * stream.counterMul + poison * 7919);
  const nonce = mod32(blockIndex * stream.nonceMul);
  const x = [
    stream.K0,
    stream.K1,
    (stream.K2 + mix) % M,
    bx32(stream.K3, nonce)
  ];
  const y = [x[0], x[1], x[2], x[3]];
  for (let round = 0; round < 6; round++) {
    arxHalfJS(x, stream.RC[0], stream.RC[1], stream.r1, stream.r2);
    arxHalfJS(x, stream.RC[2], stream.RC[3], stream.r3, stream.r1);
  }
  const out = [
    (x[0] + y[0]) % M, (x[1] + y[1]) % M, (x[2] + y[2]) % M, (x[3] + y[3]) % M
  ];
  const bytes = new Array(16);
  for (let w = 0; w < 4; w++) {
    bytes[w * 4] = out[w] % 256;
    bytes[w * 4 + 1] = Math.floor(out[w] / 256) % 256;
    bytes[w * 4 + 2] = Math.floor(out[w] / 65536) % 256;
    bytes[w * 4 + 3] = Math.floor(out[w] / 16777216) % 256;
  }
  return bytes;
}

// Mask diffusion theo vị trí (1-based) — hệ số c1/c2 sinh theo build
function diffusionMask(stream, p1) {
  return (stream.keyA * stream.c1
    + ((p1 % 65536) * stream.c2) % 256
    + (((p1 % 251) * (p1 % 251)) % 251) * stream.keyB) % 256;
}

// ============================================================
// PAYLOAD ALPHABET / SBOX / CHUỖI BASE94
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

function luaByteStringLiteral(value) {
  const bytes = typeof value === 'string' ? Array.from(new TextEncoder().encode(value)) : Array.from(value || []);
  let out = '"';
  for (const b of bytes) {
    if (b === 34) out += '\\"';
    else if (b === 92) out += '\\\\';
    else if (b === 10) out += '\\n';
    else if (b === 13) out += '\\r';
    else if (b === 9) out += '\\t';
    else if (b >= 32 && b <= 126) out += String.fromCharCode(b);
    else out += '\\' + String(b).padStart(3, '0');
  }
  return out + '"';
}
function luaQuotedStringLiteral(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function luaEncodedIdentifierLiteral(value) {
  const bytes = new TextEncoder().encode(String(value));
  return '"' + Array.from(bytes, b => '\\' + String(b).padStart(3, '0')).join('') + '"';
}

// ============================================================
// ENCODE PAYLOAD — pipeline đầy đủ:
// plain → chuỗi diffusion (feedback mã hóa) → cộng keystream ARX-4W
// → S-Box hoán vị → đóng gói base94 + byte đệm ngẫu nhiên.
// Decrypt phía Lua chạy đúng chiều ngược với cùng keystream.
// ============================================================
function encodePayloadAlphabet(bytes, keys) {
  const a = keys.alphabet;
  const sbox = keys.payloadSBox;
  const stream = keys.stream;
  let out = '';
  let prev = stream.dseed;
  let ksCache = null;
  let ksBlockIdx = -1;
  const M = 4294967296;
  for (let base = 0; base < bytes.length; base += 8192) {
    const count = Math.min(8192, bytes.length - base);
    const randomWords = new Uint32Array(count);
    if (globalThis.crypto && globalThis.crypto.getRandomValues) {
      globalThis.crypto.getRandomValues(randomWords);
    } else {
      for (let j = 0; j < count; j++) randomWords[j] = Math.floor(Math.random() * 0x100000000);
    }
    for (let j = 0; j < count; j++) {
      const i = base + j;
      const p1 = i + 1;
      const mm = diffusionMask(stream, p1);
      const d = ((bytes[i] + mm + prev) % 256 + 256) % 256;
      const bIdx = Math.floor(i / 16);
      if (bIdx !== ksBlockIdx) { ksCache = arxKeystreamBlock(stream, bIdx, 0); ksBlockIdx = bIdx; }
      const s = (d + ksCache[i % 16]) % 256;
      const enc = sbox[s];
      const maxPad = Math.floor((94 * 94 - 1 - enc) / 256);
      const packed = enc + (randomWords[j] % (maxPad + 1)) * 256;
      out += a[Math.floor(packed / 94)] + a[packed % 94];
      // feedback MÃ HÓA (không phải plain) → diffuser tự đồng bộ, chèn/cắt
      // 1 byte anywhere làm toàn bộ phía sau sai lệch ngay lập tức
      prev = (prev * 3 + d * stream.P1 + s * stream.P2 + p1 * stream.P3) % 65537;
    }
  }
  return out;
}

function calculatePayloadChecksum(bytes, keys) {
  const M1 = 2147483647;
  const M2 = 2147483629;
  const stream = keys.stream;
  let h1 = (keys.bytecodeKey * 257 + keys.operandKey * 17 + keys.payloadFirstKey * 31 + keys.payloadSecondKey) % M1;
  let h2 = (keys.firstKey * 4099 + keys.secondKey * 131 + stream.K1 % 1000003 + keys.flowKeyA) % M2;
  for (let i = 0; i < bytes.length; i++) {
    const pos = i + 1;
    h1 = (h1 * 65599 + bytes[i] + keys.firstKey + ((pos % 251) * keys.secondKey)) % M1;
    h2 = (h2 * 131071 + (bytes[i] + 1) * ((pos % 65521) + 1) + keys.flowKeyB + ((pos % 251) * keys.payloadSecondKey)) % M2;
  }
  return [h1, h2];
}

// MAC từng segment: kiểm tính toàn vẹn LAZY — segment nào bị phá chỉ chết
// đúng lúc được parse, không lộ tổng thể cho phân tích tĩnh.
function calculateSegmentMac(bytes, segId, segKey) {
  let h = (segKey * 95279 + segId * 63689 + 5501) % 2147483647;
  const n = bytes.length;
  for (let i = 0; i < n; i++) {
    h = (h * 6367 + bytes[i] + ((i + 1) * 131) % 65521) % 2147483647;
  }
  return (h + n * 17) % 2147483647;
}

// Luồng XOR per-segment (dùng cho lazy segments — byte at-rest luôn mã hóa)
function segmentStreamByte(segKey, segId, offset) {
  return (segKey * ((segId % 251) + 7) + offset * 61 + segId * 13 + ((offset * offset) % 251) * 7) % 256;
}

// ============================================================
// CAPSULE v2 — 12 byte khóa chở qua kênh puzzle-canary. Mask giải phủ
// xuất phát từ 4 seed puzzle qua ARX-4W 12 half-round (bản cũ 2 half-round
// đã bị chỉ ra là điểm yếu). JS và Lua dùng cùng công thức.
// ============================================================
function capsuleMaskJS(seeds, idx) {
  const M = 4294967296;
  const x = [
    seeds.sA % M,
    seeds.sB % M,
    (seeds.sC + idx) % M,
    seeds.sD % M
  ];
  for (let round = 0; round < 6; round++) {
    arxHalfJS(x, STREAM_RC_TEMPLATE[0], STREAM_RC_TEMPLATE[1], 16, 12);
    arxHalfJS(x, STREAM_RC_TEMPLATE[2], STREAM_RC_TEMPLATE[3], 7, 16);
  }
  return (x[0] + x[1] * 3 + x[2] * 5 + x[3] * 7) % 256;
}

// Hằng số mask capsule dùng HẰNG (không per-build) để JS và Lua khớp nhau
// tuyệt đối — độ mạnh nằm ở 12 half-round + seed puzzle 8-bit mỗi bên.
const STREAM_RC_TEMPLATE = [0x9E3779B9, 0x85EBCA77, 0xC2B2AE3D, 0x27D4EB2F];

function createKeyCapsule(keys, seeds) {
  const values = [
    keys.firstKey, keys.secondKey, keys.bytecodeKey, keys.operandKey,
    keys.payloadFirstKey, keys.payloadSecondKey, keys.rollSeed, keys.flowKeyA,
    keys.flowKeyB, keys.kTen, keys.kEleven, keys.kTwelve
  ];
  const capsule = [];
  for (let i = 1; i <= values.length; i++) {
    capsule.push(bx32(values[i - 1], capsuleMaskJS(seeds, i)));
  }
  return capsule;
}

// Chuỗi canary + puzzle tính seed (giữ cơ chế của bản cũ — proven)
function createCanaryPuzzles() {
  const pool = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const strings = [];
  for (let s = 0; s < 4; s++) {
    const len = randomInteger(28, 44);
    let str = '';
    for (let i = 0; i < len; i++) str += pool[randomInteger(0, pool.length - 1)];
    strings.push(str);
  }
  const names = ['__cA', '__cB', '__cC', '__cD'];
  const exprs = [];
  const values = [];
  for (let s = 0; s < 4; s++) {
    const str = strings[s];
    const termCount = randomInteger(2, 3);
    const terms = [];
    let sum = 0;
    for (let t = 0; t < termCount; t++) {
      const idx = randomInteger(1, str.length);
      const byteVal = str.charCodeAt(idx - 1);
      if (randomInteger(0, 1) === 0) {
        const mul = randomInteger(1, 13) * 2 + 1;
        terms.push(`__byte(${names[s]},${idx})*${mul}`);
        sum += byteVal * mul;
      } else {
        terms.push(`__byte(${names[s]},${idx})`);
        sum += byteVal;
      }
    }
    if (randomInteger(0, 1) === 0) {
      const c = randomInteger(1, 4000);
      terms.push(String(c));
      sum += c;
    }
    const value = (sum % 255) + 1;
    exprs.push(`((${terms.join('+')})%255+1)`);
    values.push(value);
  }
  return { strings, exprs, values };
}
// ============================================================
// CONSTANT CODEC v3 — vá lỗ hỏng số 4: 3-layer XOR cố định.
// Mỗi build sinh 5-8 "công thức codec" gồm 2-4 lớp trộn ngẫu nhiên
// (xor/add/sub/rot8/sbox/feedback), recipe áp dụng cho hằng số được suy
// ra từ chỉ số hằng số → không byte nào tiết lộ công thức, hai build
// liên tiếp có bộ codec hoàn toàn khác nhau. Bộ giải Lua được SINH CODE
// theo đúng recipe của build.
// ============================================================
function createCodecRecipes() {
  const recipes = [];
  const count = randomInteger(5, 8);
  for (let r = 0; r < count; r++) {
    const ops = [];
    const len = randomInteger(2, 4);
    for (let j = 0; j < len; j++) {
      const pick = randomInteger(0, 5);
      if (pick === 0) ops.push({ t: 'xor', k: randomInteger(1, 255) });
      else if (pick === 1) ops.push({ t: 'add', k: randomInteger(1, 255) });
      else if (pick === 2) ops.push({ t: 'sub', k: randomInteger(1, 255) });
      else if (pick === 3) ops.push({ t: 'rol' });
      else if (pick === 4) ops.push({ t: 'sbox' });
      else ops.push({ t: 'pos', m1: randomInteger(29, 227), m2: randomInteger(17, 199), m3: randomInteger(1, 255) });
    }
    recipes.push(ops);
  }
  // đảm bảo không có recipe nào toàn lớp yếu giống nhau
  for (const ops of recipes) {
    const kinds = new Set(ops.map(o => o.t));
    if (kinds.size === 1 && ops[0].t === 'xor') ops.push({ t: 'rol' }, { t: 'pos', m1: 73, m2: 41, m3: randomInteger(1, 255) });
  }
  return {
    recipes,
    step: randomInteger(3, 61),
    off: randomInteger(0, 60),
    fbInit: 41,
    fbSeed: randomInteger(7, 233)
  };
}

function rol8(v, r) {
  v %= 256; r %= 8;
  if (r === 0) return v;
  return ((v * Math.pow(2, r)) % 256) + Math.floor(v / Math.pow(2, 8 - r));
}

function codecEncodeByte(codec, recipeId, b, ci, bi, prevEnc) {
  let v = b;
  const ops = codec.recipes[recipeId];
  for (const op of ops) {
    if (op.t === 'xor') v = v ^ op.k;
    else if (op.t === 'add') v = (v + op.k) % 256;
    else if (op.t === 'sub') v = (v - op.k + 256) % 256;
    else if (op.t === 'rol') v = rol8(v, 1 + (ci + bi) % 7);
    else if (op.t === 'sbox') v = codec.sbox[v];
    else v = v ^ ((ci * op.m1 + bi * op.m2 + op.m3) % 256);
  }
  v = (v ^ ((prevEnc + codec.fbSeed) % 256)) % 256;
  return (v + 256) % 256;
}

function codecRecipeIndex(codec, ci) {
  return (ci * codec.step + codec.off) % codec.recipes.length;
}

// Sinh chuỗi Lua giải mã cho recipe (áp dụng ngược thứ tự lớp:
// fb-inverse chạy ĐẦU vì fb được áp dụng CUỐI cùng lúc encode)
const CI_VAR = '__ci', BI_VAR = '__bi';

function codecDecodeChainLua(codec, recipeId) {
  const ops = codec.recipes[recipeId];
  const parts = [`__v=__x32(__v,(__pe+${codec.fbSeed})%256);`];
  for (let j = ops.length - 1; j >= 0; j--) {
    const op = ops[j];
    if (op.t === 'xor') parts.push(`__v=__x32(__v,${op.k});`);
    else if (op.t === 'add') parts.push(`__v=(__v-${op.k})%256;`);
    else if (op.t === 'sub') parts.push(`__v=(__v+${op.k})%256;`);
    else if (op.t === 'rol') parts.push(`__v=__ror8(__v,1+(${CI_VAR}+${BI_VAR})%7);`);
    else if (op.t === 'sbox') parts.push(`__v=__SINV_C[__v+1];`);
    else parts.push(`__v=__x32(__v,(${CI_VAR}*${op.m1}+${BI_VAR}*${op.m2}+${op.m3})%256);`);
  }
  return parts.join('');
}

// Sinh toàn bộ khối __decode Lua cho codec của build này
function codecDecoderLua(codec) {
  const branches = codec.recipes.map((ops, r) =>
    `if __rid==${r} then ${codecDecodeChainLua(codec, r).replace(/__v=/g, '__v=')}end;`);
  return [
    'local __POW8={}do local p=1.0 for i=1,9 do __POW8[i]=p;p=p*2.0 end end',
    'local __rol8=function(v,r)v=v%256;r=r%8;if r==0 then return v end;return (v*__POW8[r+1])%256+__floor(v/__POW8[9-r]) end',
    'local __ror8=function(v,r)return __rol8(v,(8-r)%8) end',
    // __pe nạp poison — probe mềm phát hiện can thiệp thì mọi hằng số giải
    // SAU ĐÓ bị lệch ngầm (script vẫn "chạy" nhưng dữ liệu sai dần)
    '__DEC=function(chunks,__ci)',
    'local __o={};local __bi=0;local __pe=(' + codec.fbInit + '*__ci+' + codec.fbSeed + '+__poison*197)%256;local __rid=(' + CI_VAR + '*' + codec.step + '+' + codec.off + ')%' + codec.recipes.length + ';',
    'for __pi=1,#chunks do local __pt=chunks[__pi];for __j=1,#__pt do __bi=__bi+1;local __enc=__BYTE(__pt,__j);local __v=__enc;' + branches.join('') + '__o[#__o+1]=__CHAR(__v);__pe=__enc end end;',
    'return __CONCAT(__o) end'
  ].join('\n');
}

// ============================================================
// SERIALIZER v3 — payload phẳng chia segment:
//   [segCount][len+mac từng seg][xoredLen][vùng XOR][ckA][ckB]
// Byte của TỪNG segment con luôn ở trạng thái mã hóa lúc nghỉ; chỉ giải
// phóng plaintext nhất thoáng khi parse (lazy). Mỗi seg có MAC riêng nên
// phá chỗ nào chết chỗ đó, không có bản vá cục bộ.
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

// Ghi 1 prototype (KHÔNG đệ quy con — con thành tham chiếu segment)
function writeProtoBytes(p, opcodeMap, keys, childSegIds) {
  const out = [];
  appendVarint(out, p.parameterCount);
  appendVarint(out, p.maxRegister);
  appendVarint(out, p.registerOffset);
  appendVarint(out, p.isVararg ? 1 : 0);
  appendVarint(out, p.upvalues.length);
  for (const d of p.upvalues) { appendVarint(out, d[0]); appendVarint(out, d[1]); }
  const fresh = [...(p.freshRegs || [])].sort((a, b) => a - b);
  appendVarint(out, fresh.length);
  for (const r of fresh) appendVarint(out, r);
  const n = p.soa.opcodes.length;
  appendVarint(out, n);
  const flowGuards = [];
  let roll = keys.rollSeed;
  const FPRIMES = [17, 23, 43, 59, 61, 67, 71, 73];
  for (let i = 0; i < n; i++) {
    const pos = i + 1;
    const opName = p.soa.opcodes[i];
    const opNum = opcodeMap[opName];
    if (opNum === undefined) throw new LuaToolError('Opcode lạ khi serialize: ' + opName, 1, 1);
    const opcodeKey = (keys.bytecodeKey + pos * 31 + keys.operandKey * 7 + roll) % 256;
    const encOp = opNum ^ opcodeKey;
    appendVarint(out, encOp);
    roll = (encOp + roll * 17 + pos) % 256;
    const fields = [
      p.soa.regA[i], p.soa.regB[i], p.soa.regC[i], p.soa.regD[i],
      p.soa.regE[i] || 0, p.soa.regF[i] || 0, p.soa.regG[i] || 0, p.soa.regH[i] || 0
    ];
    let guard = (encOp * 31 + pos * 79 + keys.flowKeyA * 97 + keys.flowKeyB * 101) % 65521;
    for (let j = 0; j < 8; j++) {
      guard = (guard + (fields[j] % 65521) * FPRIMES[j]) % 65521;
      const mask = (keys.bytecodeKey + pos * 37 + keys.operandKey + (j + 1) * 53 + pos * j * 7) % 256;
      appendVarint(out, fields[j] ^ mask);
    }
    flowGuards.push(guard);
  }
  appendVarint(out, p.constants.length);
  const codec = keys.codec;
  for (let ci = 0; ci < p.constants.length; ci++) {
    const k = p.constants[ci];
    const recipeId = codecRecipeIndex(codec, ci + 1);
    if (k.type === 'String') {
      appendVarint(out, 1);
      // k.value là byte-string từ lexer (char 0-255), không encode UTF-8 lần nữa
      const all = Array.from(k.value, c => c.charCodeAt(0));
      for (const byte of all) if (byte > 255) throw new LuaToolError('Hằng số chuỗi chứa byte không hợp lệ.', 1, 1);
      let prevEnc = (codec.fbInit * (ci + 1) + codec.fbSeed) % 256;
      let bi = 0;
      const len = all.length;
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
      for (const blen of bounds) {
        const chunk = [];
        for (let z = 0; z < blen; z++, bi++) {
          const enc = codecEncodeByte(codec, recipeId, all[bi], ci + 1, bi + 1, prevEnc);
          prevEnc = enc;
          chunk.push(enc);
        }
        appendBytes(out, chunk);
      }
    } else if (k.type === 'Number') {
      appendVarint(out, 2);
      const text = Object.is(k.value, -0) ? '-0' : String(k.value);
      let prevEnc = (codec.fbInit * (ci + 1) + codec.fbSeed) % 256;
      let bi = 0;
      const encBytes = stringToUtf8Bytes(text).map(b => {
        bi++;
        const enc = codecEncodeByte(codec, recipeId, b, ci + 1, bi, prevEnc);
        prevEnc = enc;
        return enc;
      });
      appendBytes(out, encBytes);
    } else if (k.type === 'Boolean') {
      appendVarint(out, 3);
      let prevEnc = (codec.fbInit * (ci + 1) + codec.fbSeed) % 256;
      appendVarint(out, codecEncodeByte(codec, recipeId, k.value ? 1 : 0, ci + 1, 1, prevEnc));
    } else appendVarint(out, 0);
  }
  appendVarint(out, childSegIds.length);
  for (const id of childSegIds) appendVarint(out, id);
  appendVarint(out, flowGuards.length);
  for (const g of flowGuards) appendVarint(out, g);
  return out;
}

function appendBytes(t, bytes) {
  appendVarint(t, bytes.length);
  for (const b of bytes) t.push(b);
}

// Dựng toàn bộ segment: duyệt cây, gán segId (root=0), trả về metadata
function buildSegments(root, opcodeMap, keys) {
  const segs = []; // {bytes: plaintext byte array, children: [...]}
  const assign = (p) => {
    const segId = segs.length;
    segs.push({ proto: p, childIds: null, bytes: null });
    return segId;
  };
  const walk = (p) => {
    const segId = assign(p);
    const childIds = p.functions.map(walk);
    segs[segId].childIds = childIds;
    return segId;
  };
  walk(root);
  for (const seg of segs) {
    seg.bytes = writeProtoBytes(seg.proto, opcodeMap, keys, seg.childIds);
  }
  return segs;
}

// Ghép thành byte-stream hoàn chỉnh trước khi qua lớp mã hóa payload.
// Trả metadata để runtime nhúng giá trị checksum kỳ vọng.
// Layout: [segCount][len+mac từng seg][xoredLen][ckA][ckB][vùng XOR]
function assemblePayloadStream(segs, keys) {
  const segKey = keys.kTwelve;
  const stream = [];
  appendVarint(stream, segs.length);
  for (let s = 0; s < segs.length; s++) {
    appendVarint(stream, segs[s].bytes.length);
    appendVarint(stream, calculateSegmentMac(segs[s].bytes, s, segKey));
  }
  appendVarint(stream, segs.reduce((n, s) => n + s.bytes.length, 0));
  const xored = [];
  for (let s = 0; s < segs.length; s++) {
    const body = segs[s].bytes;
    for (let i = 0; i < body.length; i++) {
      xored.push(body[i] ^ segmentStreamByte(segKey, s, i));
    }
  }
  const [ckA, ckB] = calculatePayloadChecksum(xored, keys);
  appendVarint(stream, ckA);
  appendVarint(stream, ckB);
  const xoredStart = stream.length;
  for (const b of xored) stream.push(b);
  return { bytes: stream, ckA, ckB, xoredStart };
}

// Hash integrity cho root đã parse (đối chiếu lúc runtime khởi động)
function calculateRootHash(p, opcodeMap, keys) {
  let h = 5381;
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
  const freshRegisters = [...(p.freshRegs || [])].sort((a, b) => a - b);
  add(freshRegisters.length);
  for (const r of freshRegisters) add(r);
  let roll = keys.rollSeed;
  for (let i = 0; i < p.soa.opcodes.length; i++) {
    const pos = i + 1;
    const opcodeKey = (keys.bytecodeKey + pos * 31 + keys.operandKey * 7 + roll) % 256;
    const encOp = opcodeMap[p.soa.opcodes[i]] ^ opcodeKey;
    add(encOp);
    for (const arr of ['regA', 'regB', 'regC', 'regD', 'regE', 'regF', 'regG', 'regH']) {
      add(p.soa[arr][i] || 0);
    }
    roll = (encOp + roll * 17 + pos) % 256;
  }
  for (let ci = 0; ci < p.constants.length; ci++) {
    const k = p.constants[ci];
    if (k.type === 'String') {
      add(1);
      const bytes = Array.from(k.value, c => c.charCodeAt(0));
      const rid = codecRecipeIndex(keys.codec, ci + 1);
      let prevEnc = (keys.codec.fbInit * (ci + 1) + keys.codec.fbSeed) % 256;
      for (let bi = 0; bi < bytes.length; bi++) {
        const enc = codecEncodeByte(keys.codec, rid, bytes[bi], ci + 1, bi + 1, prevEnc);
        prevEnc = enc;
        add(enc);
      }
    } else if (k.type === 'Number') { add(2); add(k.value); }
    else if (k.type === 'Boolean') { add(3); add(k.value ? 1 : 0); }
    else add(0);
  }
  add(p.functions.length);
  return h;
}
// ============================================================
// VM GENERATOR v3
// Runtime 3 lớp IIFE: L0 (canary + puzzle + capsule + blob) →
// L1 (ARX-4W unlock 12 khóa + probe tier-1) →
// L2 (payload decode, lazy segment loader + MAC, selfGuard, dispatch
// đa hình, VM loop, anti-tamper 2 lớp có poison).
// Toàn bộ số học dùng float-anchor để JS-encode ↔ Lua-decode khớp bit.
// Slot layout của prototype lúc runtime:
//   p[1]=param p[2]=maxReg p[3]=regOffset p[4]=vararg p[5]=upvalues
//   p[6]=opcode ENCODED p[7..14]=trường A..H p[15]=freshRegs p[16]=guards
//   p[17]=constants p[18]=con (segId) p[19]=cache decode hằng số
//   p[20]=opcode ĐÃ GIẢI MÃ (tính 1 lần lúc parse — không lặp mỗi lần gọi)
// ============================================================
function luaErrBytes(s) {
  const key = randomInteger(1, 255);
  const encoded = Array.from(new TextEncoder().encode(s), (value, index) => {
    const position = index + 1;
    const mask = (key + position * 73 + position * position * 19) % 256;
    return value ^ mask;
  });
  return '__fail(__err({' + encoded.join(',') + '},' + key + '),0)';
}

// Lỗi câm: error("",0) — không mở bất kỳ thông tin nào cho người phân tích
const LUA_SILENT_DIE = '__fail("",0)';

function encodeNumberExpression(n, runtimeProtection = true) {
  if (!Number.isSafeInteger(n)) return String(n);
  const negative = n < 0;
  const value = Math.abs(n);
  if (value > 0xffffffff) return String(n);
  const bytes = [
    Math.floor(value / 16777216) % 256,
    Math.floor(value / 65536) % 256,
    Math.floor(value / 256) % 256,
    value % 256
  ];
  const weights = [16777216, 65536, 256, 1];
  const terms = bytes.map((part, index) => `(${part}*${weights[index]})`);
  for (let i = terms.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [terms[i], terms[j]] = [terms[j], terms[i]];
  }
  const expression = '(' + terms.join('+') + ')';
  if (!runtimeProtection) return negative ? '(-' + expression + ')' : expression;
  const multiplier = randomInteger(19, 113);
  const offset = randomInteger(7, 241);
  const dynamic = `(((__byte(__char(__runtimeSeed),1)*${multiplier}+${offset})%256)-((__runtimeSeed*${multiplier}+${offset})%256))`;
  const protectedExpression = `((${expression})+${dynamic})`;
  return negative ? '(-' + protectedExpression + ')' : protectedExpression;
}

function buildRuntimePaddingBlock(runtimeProtection) {
  const variant = randomInteger(0, 2);
  const nm = () => '__pad' + randomInteger(100000, 99999999);
  if (variant === 0) {
    const names = [nm(), nm(), nm()];
    return 'do local ' + names[0] + '=' + encodeNumberExpression(randomInteger(1000, 999999), runtimeProtection) +
      ';local ' + names[1] + '=' + encodeNumberExpression(randomInteger(1000, 999999), runtimeProtection) +
      ';local ' + names[2] + '=' + encodeNumberExpression(randomInteger(1000, 999999), runtimeProtection) + ';' +
      names[0] + '=(' + names[0] + '*17+' + names[1] + '*31+' + names[2] + ')%1000003;if ' +
      names[0] + '==' + names[1] + ' then ' + names[0] + '=' + names[0] + '+1 end end';
  }
  if (variant === 1) {
    const names = [nm(), nm()];
    return 'do local ' + names[0] + '=' + encodeNumberExpression(randomInteger(64, 4096), runtimeProtection) +
      ';local ' + names[1] + '=' + encodeNumberExpression(randomInteger(64, 4096), runtimeProtection) + ';while ' +
      names[0] + '>0 do ' + names[1] + '=' + names[1] + '+' + names[0] + '%7;' + names[0] + '=' + names[0] + '-3 end;if ' +
      names[1] + '>4294967295 then ' + names[1] + '=0 end end';
  }
  const names = [nm(), nm(), nm()];
  return 'do local ' + names[0] + '={' + encodeNumberExpression(randomInteger(5, 99), runtimeProtection) + ',' +
    encodeNumberExpression(randomInteger(5, 99), runtimeProtection) + '};local ' + names[1] + '=0;for ' + names[2] + '=1,2 do ' +
    names[1] + '=' + names[1] + '+' + names[0] + '[' + names[2] + ']*' + names[2] + ' end;if ' +
    names[1] + '%2==0 then ' + names[1] + '=' + names[1] + '+1 end end';
}

function splitPayloadString(value, count) {
  const parts = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const remaining = value.length - offset;
    const slots = count - i;
    const average = Math.max(1, Math.floor(remaining / slots));
    const minimum = Math.max(1, Math.floor(average * 0.68));
    const maximum = i === count - 1 ? remaining : Math.min(remaining - (slots - 1), Math.max(minimum, Math.ceil(average * 1.32)));
    const size = i === count - 1 ? remaining : randomInteger(minimum, maximum);
    parts.push(value.slice(offset, offset + size));
    offset += size;
  }
  return parts;
}

// ============================================================
// HANDLER BODIES — sinh thân lệnh theo bảng slot ({a,b,c,d} → tên biến).
// FUSE dùng 2 bảng slot (a..d cho lệnh 1, e..h cho lệnh 2).
// ============================================================
function createHandlerFactory() {
  let tmpN = 0;
  const tmp = () => '__t' + (++tmpN) + 'q';

  const binV = opExpr => slot => [
    `__set(__r,${slot.a},${opExpr(`__get(__r,${slot.b})`, `__get(__r,${slot.c})`)});`,
    () => { const x = tmp(), y = tmp(); return `local ${x}=__get(__r,${slot.b});local ${y}=__get(__r,${slot.c});__set(__r,${slot.a},${opExpr(x, y)});`; },
    () => { const x = tmp(), y = tmp(); return `local ${y}=__get(__r,${slot.c});local ${x}=__get(__r,${slot.b});__set(__r,${slot.a},${opExpr(x, y)});`; }
  ];
  const unaV = opExpr => slot => [
    `__set(__r,${slot.a},${opExpr(`__get(__r,${slot.b})`)});`,
    () => { const x = tmp(); return `local ${x}=__get(__r,${slot.b});__set(__r,${slot.a},${opExpr(x)});`; }
  ];

  const V = {
    LOADK: slot => [`__set(__r,${slot.a},__read(__p,${slot.b}));`, () => { const x = tmp(); return `local ${x}=__read(__p,${slot.b});__set(__r,${slot.a},${x});`; }],
    MOVE: slot => [`__set(__r,${slot.a},__get(__r,${slot.b}));`, () => { const x = tmp(); return `local ${x}=__get(__r,${slot.b});__set(__r,${slot.a},${x});`; }],
    LOADNIL: slot => [`__set(__r,${slot.a},nil);`, () => { const x = tmp(); return `do local ${x}=nil;__set(__r,${slot.a},${x}) end;`; }],
    LOADBOOL: slot => [`__set(__r,${slot.a},${slot.b}~=0);`, () => `do local __lb=(${slot.b}~=0);__set(__r,${slot.a},__lb);end;`],
    JMP: slot => [`__pc=${slot.a};`],
    JMPIF: slot => [`if __get(__r,${slot.a}) then __pc=${slot.b} end;`],
    JMPIFNOT: slot => [`if not __get(__r,${slot.a}) then __pc=${slot.b} end;`],
    TEST: slot => [`if (not not __get(__r,${slot.a}))~=(${slot.b}~=0) then __pc=__pc+1 end;`],
    TESTSET: slot => [`if (not not __get(__r,${slot.b}))==(${slot.c}~=0) then __set(__r,${slot.a},__get(__r,${slot.b})) else __pc=__pc+1 end;`],
    RETURN: slot => [`local __vs={};for __i=0,${slot.b}-1 do __vs[__i+1]=__get(__r,${slot.a}+__i) end;return __unpack(__vs,1,${slot.b});`],
    RETURNVAR: slot => [`local __vs={};for __i=0,${slot.b}-1 do __vs[__i+1]=__get(__r,${slot.a}+__i) end;for __i=1,__varargCount do __vs[${slot.b}+__i]=__varargs[__i] end;return __unpack(__vs,1,${slot.b}+__varargCount);`],
    RETURNMULTI: slot => [`local __vs={};for __i=0,${slot.b}-1 do __vs[__i+1]=__get(__r,${slot.a}+__i) end;local __tail=__get(__r,${slot.c});if __tail and __tail[__VTAG] then __tail=__tail[__VBOX] end;local __cnt=__tail and (__tail[__NF] or #__tail) or 0;for __i=1,__cnt do __vs[${slot.b}+__i]=__tail[__i] end;return __unpack(__vs,1,${slot.b}+__cnt);`],
    GETGLOBAL: slot => [`__set(__r,${slot.a},__env[__read(__p,${slot.b})]);`, () => { const x = tmp(); return `local ${x}=__read(__p,${slot.b});__set(__r,${slot.a},__env[${x}]);`; }],
    SETGLOBAL: slot => [`__env[__read(__p,${slot.b})]=__get(__r,${slot.a});`, () => { const x = tmp(); return `local ${x}=__get(__r,${slot.a});__env[__read(__p,${slot.b})]=${x};`; }],
    GETTABLE: slot => [`__set(__r,${slot.a},__get(__r,${slot.b})[__get(__r,${slot.c})]);`, () => { const x = tmp(), y = tmp(); return `local ${x}=__get(__r,${slot.b});local ${y}=__get(__r,${slot.c});__set(__r,${slot.a},${x}[${y}]);`; }],
    SETTABLE: slot => [`__get(__r,${slot.a})[__get(__r,${slot.b})]=__get(__r,${slot.c});`, () => { const x = tmp(), y = tmp(), z = tmp(); return `local ${x}=__get(__r,${slot.a});local ${y}=__get(__r,${slot.b});local ${z}=__get(__r,${slot.c});${x}[${y}]=${z};`; }],
    NEWTABLE: slot => [`__set(__r,${slot.a},{});`, () => { const x = tmp(); return `local ${x}={};__set(__r,${slot.a},${x});`; }],
    SELF: slot => [`local __o=__get(__r,${slot.b});__set(__r,${slot.a},__o[__get(__r,${slot.c})]);__set(__r,${slot.a}+1,__o);`],
    CLOSURE: slot => [
      `local __ch=__rs(__p[18][${slot.b}],__p[2],#__p[5]);` +
      `local __cap={};for __i=1,#__ch[5] do local __d=__ch[5][__i];` +
      `if __d[1]==0 then if __p[15][__d[2]] then local __bx=__r[__d[2]];__cap[__i]={__bx and __bx[1]} else __cap[__i]=__r[__d[2]] end ` +
      `else __cap[__i]=__up[__d[2]] end end;` +
      `__set(__r,${slot.a},function(...) return __VM(__ch,{...},__cap,...) end);`
    ],
    VARARG: slot => [`for __i=0,${slot.b}-1 do __set(__r,${slot.a}+__i,__varargs[__i+1]) end;`],
    VARARGTABLE: slot => [`__set(__r,${slot.a},{[__VTAG]=true,[__VBOX]=__varargs});`],
    SETLIST: slot => [`local __v=__get(__r,${slot.c});local __t=__get(__r,${slot.a});if __v and __v[__VTAG] then local __values=__v[__VBOX];for __i=1,__values[__NF] do __t[${slot.b}+__i-1]=__values[__i] end else __t[${slot.b}]=__v end;`],
    FORPREP: slot => [`local __stv=__get(__r,${slot.c});if __stv==0 then ${luaErrBytes("'for' step is zero")} end;__set(__r,${slot.a},__get(__r,${slot.a})-__stv);`],
    FORLOOP: slot => [`local __s=__get(__r,${slot.c});local __n=__get(__r,${slot.a})+__s;__set(__r,${slot.a},__n);if (__s>=0 and __n<=__get(__r,${slot.b})) or (__s<0 and __n>=__get(__r,${slot.b})) then __pc=${slot.d} end;`],
    TFORPREP: slot => [`__set(__r,${slot.a},__get(__r,${slot.a})-__get(__r,${slot.c}));`],
    NEWBOX: slot => [`__r[${slot.a}]={__r[${slot.a}] and __r[${slot.a}][1]};`],
    TFORLOOP: slot => [`local __it=__get(__r,${slot.a});local __st=__get(__r,${slot.a}+1);local __ct=__get(__r,${slot.a}+2);local __vs={__it(__st,__ct)};__set(__r,${slot.a}+2,__vs[1]);if __vs[1]~=nil then for __i=1,${slot.b} do __set(__r,${slot.a}+2+__i,__vs[__i]) end;__pc=${slot.c} end;`],
    NOP: () => ['', 'do end;'],
    HALT: () => ['return;'],
    GETUPVAL: slot => [`__set(__r,${slot.a},__up[${slot.b}] and __up[${slot.b}][1]);`, () => { const x = tmp(); return `local ${x}=__up[${slot.b}] and __up[${slot.b}][1];__set(__r,${slot.a},${x});`; }],
    SETUPVAL: slot => [`if __up[${slot.b}] then __up[${slot.b}][1]=__get(__r,${slot.a}) end;`],
    GHOST_MIX: slot => [`local __gx=__get(__r,${slot.b});local __gy=__get(__r,${slot.c});if type(__gx)=="number" and type(__gy)=="number" then __set(__r,${slot.a},(__gx*257.0+__gy*17.0)%65521.0) else __set(__r,${slot.a},__gx) end;`],
    GHOST_FOLD: slot => [`local __gx=__get(__r,${slot.b});local __gy=__get(__r,${slot.c});if type(__gx)=="number" and type(__gy)=="number" then __set(__r,${slot.a},(__gx+__gy*31.0)%65521.0) else __set(__r,${slot.a},__gy) end;`],
    GHOST_ROUTE: slot => [`local __gx=__get(__r,${slot.a});local __gy=__get(__r,${slot.b});if type(__gx)=="number" and type(__gy)=="number" then local __gz=(__gx*3.0+__gy*5.0)%65521.0 end;`],
    ADD: binV((x, y) => `(${x}+${y})`),
    SUB: binV((x, y) => `(${x}-${y})`),
    MUL: binV((x, y) => `(${x}*${y})`),
    DIV: binV((x, y) => `(${x}/${y})`),
    IDIV: binV((x, y) => `__floor((${x})/(${y}))`),
    MOD: binV((x, y) => `(${x}%${y})`),
    POW: binV((x, y) => `(${x}^${y})`),
    CONCAT: binV((x, y) => `(${x}..${y})`),
    EQ: binV((x, y) => `(${x}==${y})`),
    NEQ: binV((x, y) => `(${x}~=${y})`),
    LT: binV((x, y) => `(${x}<${y})`),
    LE: binV((x, y) => `(${x}<=${y})`),
    GT: binV((x, y) => `(${x}>${y})`),
    GE: binV((x, y) => `(${x}>=${y})`),
    BAND: binV((x, y) => `__band(${x},${y})`),
    BOR: binV((x, y) => `__bor(${x},${y})`),
    BXOR: binV((x, y) => `__x32(${x},${y})`),
    SHL: binV((x, y) => `__shl(${x},${y})`),
    SHR: binV((x, y) => `__shr(${x},${y})`),
    UNM: unaV(x => `(-${x})`),
    LEN: unaV(x => `(#${x})`),
    NOT: unaV(x => `(not ${x})`),
    BNOT: unaV(x => `__bitnot(${x})`)
  };

  const callBody = (slot, varargAware) => {
    const collectArg = varargAware
      ? `if __i==${slot.b}-1 and type(__v)=="table" and __v[__VTAG] then local __vv=__v[__VBOX];for __j=1,__vv[__NF] do __nc=__nc+1;__args[__nc]=__vv[__j] end else __nc=__nc+1;__args[__nc]=__v end`
      : `__nc=__nc+1;__args[__nc]=__v`;
    return `local __fn=__get(__r,${slot.a});local __args={};local __nc=0;` +
      `for __i=1,${slot.b}-1 do local __v=__get(__r,${slot.a}+__i);${collectArg} end;` +
      `local __res=__pack(__fn(__unpack(__args,1,__nc)));` +
      `if ${slot.c}==65535 then __set(__r,${slot.a},{[__VTAG]=true,[__VBOX]=__res}) elseif ${slot.c}>0 then for __i=1,${slot.c} do __set(__r,${slot.a}+__i-1,__res[__i]) end end;`;
  };

  return {
    bodyFor(name, slot, opts = {}) {
      let prefix = '';
      if (opts.junkPrefix) prefix = opts.junkPrefix;
      if (name === 'CALL') return prefix + callBody(slot, false);
      if (name === 'CALLVAR') return prefix + callBody(slot, true);
      const gen = V[name];
      if (!gen) throw new Error('Thiếu handler: ' + name);
      const variants = gen(slot);
      const pick = variants[randomInteger(0, variants.length - 1)];
      return prefix + (typeof pick === 'function' ? pick() : pick);
    }
  };
}

const COLD_OPS = new Set(['LOADNIL', 'LOADBOOL', 'DIV', 'IDIV', 'MOD', 'POW', 'BAND', 'BOR', 'BXOR', 'SHL', 'SHR', 'BNOT', 'NEWTABLE', 'VARARGTABLE', 'SETLIST', 'GHOST_MIX', 'GHOST_FOLD', 'GHOST_ROUTE', 'TEST', 'TESTSET', 'HALT', 'SETGLOBAL', 'TFORLOOP']);
const HOT_OPS = new Set(['MOVE', 'JMP', 'JMPIF', 'JMPIFNOT', 'FORLOOP', 'FORPREP', 'CALL', 'CALLVAR', 'RETURN', 'RETURNVAR', 'RETURNMULTI', 'GETUPVAL', 'SETUPVAL', 'ADD', 'SUB', 'MUL', 'LOADK', 'GETTABLE', 'SETTABLE', 'EQ', 'LT', 'LE', 'CONCAT']);

function buildJunkPrefix(maxRegister) {
  if (randomInteger(0, 9) >= 4) return '';
  const rr = randomInteger(1, Math.max(1, Math.min(maxRegister, 2048)));
  const u = '__jx' + randomInteger(1000, 999999);
  const kind = randomInteger(0, 3);
  if (kind === 0) return `local ${u}=__get(__r,${rr});`;
  if (kind === 1) return `local ${u}=type(__get(__r,${rr}))=="number" and __floor(__get(__r,${rr})*1.0)%13 or 5;`;
  if (kind === 2) return `local ${u}=__x32((__get(__r,${rr}) and 1 or 0),${randomInteger(0, 255)});`;
  return `local ${u}=__TO(__get(__r,${rr}));`;
}

// ============================================================
// DISPATCH đa hình — 3 style sinh code khác hẳn nhau mỗi build:
//   tree   : cây so sánh nhị phân trên opnum (không còn if-chain phẳng)
//   hybrid : một phần op chạy qua bảng closure, phần còn lại qua cây
//   bucket : routing số học (op*A)%P rồi chia nhóm
// Kèm ghost-opcode (handler thật nhưng không lệnh nào dùng) và chaff.
// ============================================================
const PRIME_POOL = [257, 263, 269, 271, 277, 281, 283, 293, 307, 311, 313, 317, 331, 337, 347, 349, 353, 359, 367, 373, 379, 383, 389, 397, 401, 409, 419, 421, 431, 433];

function pickGhostOpnums(usedNums, count) {
  const used = new Set(usedNums);
  const ghosts = [];
  let guard = 0;
  while (ghosts.length < count && guard < 5000) {
    guard++;
    const n = randomInteger(1, 255);
    if (!used.has(n)) { used.add(n); ghosts.push(n); }
  }
  return ghosts;
}

function buildTreeDispatch(entries, failExpr, chaffNum) {
  const sorted = [...entries].sort((x, y) => x.num - y.num);
  const build = (lo, hi) => {
    const size = hi - lo;
    if (size <= 0) return failExpr;
    if (size <= 3) {
      let s = 'if ' + sorted[lo].num + '==__op then ' + sorted[lo].body;
      for (let i = lo + 1; i < hi; i++) s += ' elseif ' + sorted[i].num + '==__op then ' + sorted[i].body;
      if (chaffNum > 0 && randomInteger(0, 2) === 0) s += ' elseif __faux==' + chaffNum + ' then do end';
      s += ' else ' + failExpr + ' end';
      return s;
    }
    const mid = lo + (size >> 1);
    const threshold = sorted[mid - 1].num;
    const left = build(lo, mid);
    const right = build(mid, hi);
    return 'if __op<=' + threshold + ' then ' + left + ' else ' + right + ' end';
  };
  return build(0, sorted.length);
}

function buildDispatch(opEntries, ghostEntries, maxOp, style) {
  const failExpr = LUA_SILENT_DIE;
  const chaffNum = 900000 + randomInteger(1000, 999999);
  const allEntries = [...opEntries, ...ghostEntries];
  if (style === 'tree') {
    return { prelude: 'local __zx=0', loop: buildTreeDispatch(allEntries, failExpr, chaffNum) };
  }
  if (style === 'hybrid') {
    const closureCount = Math.max(3, Math.floor(opEntries.length * 0.32));
    const coldPool = opEntries.filter(e => COLD_OPS.has(e.name) || randomInteger(0, 4) === 0);
    const chosen = [];
    const pool = coldPool.length >= closureCount ? coldPool : opEntries.slice();
    for (let i = 0; i < closureCount && pool.length; i++) {
      const idx = randomInteger(0, pool.length - 1);
      chosen.push(pool.splice(idx, 1)[0]);
    }
    const chosenNums = new Set(chosen.map(e => e.num));
    const rest = allEntries.filter(e => !chosenNums.has(e.num));
    const declNames = chosen.map((_, i) => '__H' + i).join(',') + ',__HT';
    const fnDefs = [];
    for (let i = 0; i < chosen.length; i++) {
      const e = chosen[i];
      fnDefs.push('__H' + i + '=function()local __pI=__pc-1;local __a=__p[7][__pI] or 0;local __b=__p[8][__pI] or 0;local __c=__p[9][__pI] or 0;local __d=__p[10][__pI] or 0;local __e=__p[11][__pI] or 0;local __f=__p[12][__pI] or 0;local __g=__p[13][__pI] or 0;local __h=__p[14][__pI] or 0;' + e.body + ' end');
    }
    const ht = '__HT={' + chosen.map((e, i) => `[${e.num}]=__H${i}`).join(',') + '}';
    const loop = 'do local __hf=__HT[__op];if __hf then __hf(); else ' +
      (rest.length ? buildTreeDispatch(rest, failExpr, chaffNum) : failExpr) + ' end end';
    return { prelude: ['local ' + declNames].concat(fnDefs, [ht]).join('\n'), loop };
  }
  // bucket: routing số học rồi chia nhóm if-chain
  const P = PRIME_POOL.filter(p => p > maxOp + 8);
  const prime = P[randomInteger(0, P.length - 1)] || 65537;
  let mult = randomInteger(3, 61);
  if (mult % 2 === 0) mult += 1;
  const bucketCount = randomInteger(4, 7);
  const buckets = new Map();
  for (const e of allEntries) {
    const bk = ((e.num * mult) % prime) % bucketCount;
    if (!buckets.has(bk)) buckets.set(bk, []);
    buckets.get(bk).push(e);
  }
  const bkKeys = Array.from(buckets.keys()).sort((a, b) => a - b);
  let loop = 'local __bk=(__op*' + mult + ')%' + prime + '%' + bucketCount + ';';
  for (let i = 0; i < bkKeys.length; i++) {
    const members = buckets.get(bkKeys[i]);
    let chain = 'if ' + members[0].num + '==__op then ' + members[0].body;
    for (let m = 1; m < members.length; m++) chain += ' elseif ' + members[m].num + '==__op then ' + members[m].body;
    chain += ' else ' + failExpr + ' end';
    loop += (i === 0 ? 'if __bk==' + bkKeys[i] + ' then ' + chain : ' elseif __bk==' + bkKeys[i] + ' then ' + chain);
  }
  loop += ' else ' + failExpr + ' end';
  return { prelude: 'local __zx=0', loop };
}

// ============================================================
// SINH RUNTIME HOÀN CHỈNH
// ============================================================
const TARGET_FIELD_MAP = { JMP: 'a', JMPIF: 'b', JMPIFNOT: 'b', FORLOOP: 'd', TFORLOOP: 'c' };
const SLOT_INDEX = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 };
const SLOT_LETTERS = ['a', 'b', 'c', 'd'];

function registerFieldsFor(name, registry) {
  const fields = [];
  if (name.indexOf('FUSE') === 0) {
    const t = registry.fuseByName[name];
    if (!t) return fields;
    for (const f of OP_FIELD_MAP[t.first] || []) {
      if (TARGET_FIELD_MAP[t.first] !== f) fields.push(SLOT_INDEX[f]);
    }
    for (const f of OP_FIELD_MAP[t.second] || []) {
      if (TARGET_FIELD_MAP[t.second] !== f) fields.push(4 + SLOT_INDEX[f]);
    }
    return fields;
  }
  for (const f of OP_FIELD_MAP[name] || []) {
    if (TARGET_FIELD_MAP[name] !== f) fields.push(SLOT_INDEX[f]);
  }
  return fields;
}

// Sinh kiểm tra ngữ nghĩa đặc biệt (đích nhảy / index hằng số / vùng call)
// cho một opcode — trả về thân hàm Lua(p, i, n, m) hoặc rỗng.
function specialCheckLua(name, registry) {
  const die = LUA_SILENT_DIE;
  const L = letter => 'p[' + (6 + SLOT_INDEX[letter]) + '][i]';
  if (name.indexOf('FUSE') === 0) {
    const t = registry.fuseByName[name];
    if (!t) return '';
    const firstChecks = fuseHalfChecks(t.first, l => 'p[' + (6 + SLOT_INDEX[l]) + '][i]');
    const secondChecks = fuseHalfChecks(t.second, l => 'p[' + (10 + SLOT_INDEX[l]) + '][i]');
    return firstChecks + secondChecks;
  }
  switch (name) {
    case 'JMP': return `local t=${L('a')};if t<1 or t>n+1 then ${die} end;`;
    case 'JMPIF': case 'JMPIFNOT': return `local t=${L('b')};if t<1 or t>n+1 then ${die} end;`;
    case 'FORLOOP': return `local t=${L('d')};if t<1 or t>n+1 then ${die} end;`;
    case 'TFORLOOP': {
      const a = L('a'), b = L('b'), c = L('c');
      return `local t=${c};if t<1 or t>n+1 then ${die} end;if ${a}+2+${b}>m then ${die} end;`;
    }
    case 'LOADK': return `local k=${L('b')};if k<1 or k>#p[17] then ${die} end;`;
    case 'GETGLOBAL': case 'SETGLOBAL': return `local k=${L('b')};if k<1 or k>#p[17] or p[17][k][1]~=1 then ${die} end;`;
    case 'CLOSURE': return `local k=${L('b')};if k<1 or k>#p[18] then ${die} end;`;
    case 'GETUPVAL': case 'SETUPVAL': return `local k=${L('b')};if k<1 or k>#p[5] then ${die} end;`;
    case 'CALL': case 'CALLVAR': {
      const a = L('a'), b = L('b'), c = L('c');
      return `local a=${a};local b=${b};local c=${c};if b<1 or a+b-1>m or (c~=65535 and c>0 and a+c-1>m) then ${die} end;`;
    }
    case 'RETURN': case 'RETURNVAR': case 'VARARG': {
      const a = L('a'), b = L('b');
      return `local a=${a};local b=${b};if b>0 and a+b-1>m then ${die} end;`;
    }
    case 'RETURNMULTI': {
      const a = L('a'), b = L('b');
      return `local a=${a};local b=${b};if b>0 and a+b-1>m then ${die} end;`;
    }
    case 'SELF': return `if ${L('a')}+1>m then ${die} end;`;
    default: return '';
  }
}

function fuseHalfChecks(opName, at) {
  const die = LUA_SILENT_DIE;
  switch (opName) {
    case 'JMP': return `local t=${at('a')};if t<1 or t>n+1 then ${die} end;`;
    case 'JMPIF': case 'JMPIFNOT': return `local t=${at('b')};if t<1 or t>n+1 then ${die} end;`;
    case 'FORLOOP': return `local t=${at('d')};if t<1 or t>n+1 then ${die} end;`;
    case 'TFORLOOP': return `local t=${at('c')};if t<1 or t>n+1 then ${die} end;if ${at('a')}+2+${at('b')}>m then ${die} end;`;
    case 'LOADK': return `local k=${at('b')};if k<1 or k>#p[17] then ${die} end;`;
    case 'GETGLOBAL': case 'SETGLOBAL': return `local k=${at('b')};if k<1 or k>#p[17] or p[17][k][1]~=1 then ${die} end;`;
    case 'CLOSURE': return `local k=${at('b')};if k<1 or k>#p[18] then ${die} end;`;
    case 'GETUPVAL': case 'SETUPVAL': return `local k=${at('b')};if k<1 or k>#p[5] then ${die} end;`;
    case 'CALL': case 'CALLVAR': return `local a=${at('a')};local b=${at('b')};local c=${at('c')};if b<1 or a+b-1>m or (c~=65535 and c>0 and a+c-1>m) then ${die} end;`;
    case 'RETURN': case 'RETURNVAR': case 'VARARG': return `local a=${at('a')};local b=${at('b')};if b>0 and a+b-1>m then ${die} end;`;
    case 'RETURNMULTI': return `local a=${at('a')};local b=${at('b')};if b>0 and a+b-1>m then ${die} end;`;
    case 'SELF': return `if ${at('a')}+1>m then ${die} end;`;
    default: return '';
  }
}

function generateLuaRuntime(prototype, opcodeMap, registry, keys, runtimeOptions = {}) {
  const rp = runtimeOptions.runtimeProtection !== false;
  const segs = buildSegments(prototype, opcodeMap, keys);
  const payloadMeta = assemblePayloadStream(segs, keys);
  const encodedPayload = encodePayloadAlphabet(payloadMeta.bytes, keys);
  const fragmentCount = Math.min(14, Math.max(6, Math.ceil(encodedPayload.length / 16000)));
  const fragments = splitPayloadString(encodedPayload, fragmentCount);
  const fragmentAssignments = fragments.map((fragment, index) => `__BLOB[${index + 1}]=${luaQuotedStringLiteral(fragment)}`);

  const enc = luaEncodedIdentifierLiteral;
  const NF = keys.countField, VBOX = keys.boxField;

  // bộ chữ cái indirection cho tên global nhạy cảm (v1 giữ nguyên cơ chế)
  let alphaMul;
  do { alphaMul = randomInteger(1, 25); } while (alphaMul % 2 === 0 || alphaMul === 13);
  const alphaOff = randomInteger(0, 25);
  const alphaChars = Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + ((i * alphaMul + alphaOff) % 26)));
  const alphaShift = randomInteger(1, 255);
  const alphaStep = randomInteger(17, 113);
  const alphaEncoded = alphaChars.map((ch, index) => (ch.charCodeAt(0) + alphaShift + ((index + 1) * alphaStep)) % 256);
  const alphaIndex = new Map(alphaChars.map((ch, i) => [ch, i + 1]));
  const KREF = value => '__K({' + Array.from(value, ch => {
    const idx = alphaIndex.get(ch);
    if (!idx) throw new Error('Runtime key alphabet mismatch.');
    return idx;
  }).join(',') + '})';

  const rcTempl = STREAM_RC_TEMPLATE;

  // Sinh thân __capm Lua: 12 half-round từ template hằng — khớp capsuleMaskJS
  let capmBody = 'local __capm=function(idx)local w0,w1,w2,w3=__sA*1.0,__sB*1.0,(__sC+idx*1.0)%4294967296.0,__sD*1.0;';
  for (let r = 0; r < 6; r++) {
    capmBody += `w0,w1,w2,w3=__arxhalf(w0,w1,w2,w3,${rcTempl[0]}.0,${rcTempl[1]}.0,16,12);`;
    capmBody += `w0,w1,w2,w3=__arxhalf(w0,w1,w2,w3,${rcTempl[2]}.0,${rcTempl[3]}.0,7,16);`;
  }
  capmBody += 'return __floor(w0+__floor(w1)*3.0+__floor(w2)*5.0+__floor(w3)*7.0)%256 end';

  // canary checksum
  const canaryStr = keys.puzzles.strings[0];
  let canSum = 0;
  for (let i = 1; i <= canaryStr.length; i++) canSum = (canSum + canaryStr.charCodeAt(i - 1) * i) % 99991;

  const integrityHash = calculateRootHash(prototype, opcodeMap, keys);
  const [ckA, ckB] = [payloadMeta.ckA, payloadMeta.ckB];

  // ---------- dispatch ----------
  const factory = createHandlerFactory();
  const entries = [];
  for (const name of Object.keys(opcodeMap)) {
    const num = opcodeMap[name];
    let body;
    if (name.indexOf('FUSE') === 0) {
      const t = registry.fuseByName[name];
      body = factory.bodyFor(t.first, { a: '__a', b: '__b', c: '__c', d: '__d' }) +
        factory.bodyFor(t.second, { a: '__e', b: '__f', c: '__g', d: '__h' });
    } else {
      const cold = COLD_OPS.has(name);
      const junkPrefix = cold && randomInteger(0, 9) < 6 ? buildJunkPrefix(prototype.maxRegister) : '';
      body = factory.bodyFor(name, { a: '__a', b: '__b', c: '__c', d: '__d' }, { junkPrefix });
    }
    entries.push({ num, name, body });
  }
  const ghostNums = pickGhostOpnums(Object.values(opcodeMap), randomInteger(4, 6));
  const ghostEntries = ghostNums.map(num => {
    const ghostName = ['GHOST_MIX', 'GHOST_FOLD', 'GHOST_ROUTE'][randomInteger(0, 2)];
    return { num, name: 'ghost:' + ghostName, body: factory.bodyFor(ghostName, { a: '__a', b: '__b', c: '__c', d: '__d' }) };
  });
  const allNums = Object.values(opcodeMap);
  const maxOp = Math.max(...allNums, ...ghostNums);
  const styleRoll = randomInteger(1, 100);
  const dispatchStyle = styleRoll <= 40 ? 'tree' : styleRoll <= 65 ? 'hybrid' : 'bucket';
  const dispatch = buildDispatch(entries, ghostEntries, maxOp, dispatchStyle);

  const knownOpsLua = '{' + allNums.concat(ghostNums).map(v => `[${v}]=true`).join(',') + '}';
  const regFields = {};
  for (const name of Object.keys(opcodeMap)) regFields[name] = registerFieldsFor(name, registry);
  const regFieldsLua = '{' + Object.keys(opcodeMap).map(name =>
    `[${opcodeMap[name]}]={${regFields[name].join(',')}}`).join(',') + '}';

  const ckLua = {};
  for (const name of Object.keys(opcodeMap)) {
    const checks = specialCheckLua(name, registry);
    if (checks) ckLua[opcodeMap[name]] = checks;
  }
  const ckLuaText = '{' + Object.keys(ckLua).map(num =>
    `[${num}]=function(p,i,n,m) ${ckLua[num]} end`).join(',') + '}';

  const samplePrime = [61, 67, 71, 73, 79, 83, 89, 97][randomInteger(0, 7)];
  const decLines = codecDecoderLua(keys.codec);
  const inverseSBox = new Array(256);
  for (let i = 0; i < 256; i++) inverseSBox[keys.payloadSBox[i]] = i;
  const codecInverseSBox = new Array(256);
  for (let i = 0; i < 256; i++) codecInverseSBox[keys.codec.sbox[i]] = i;
  const sboxKey = randomInteger(1, 255);
  const codecSboxKey = randomInteger(1, 255);
  const sboxEncoded = inverseSBox.map((v, i) => v ^ ((sboxKey + (i + 1) * 37 + (i + 1) * (i + 1) * 11) % 256));
  const codecSboxEncoded = codecInverseSBox.map((v, i) => v ^ ((codecSboxKey + (i + 1) * 41 + (i + 1) * (i + 1) * 13) % 256));
  const alphaKey = randomInteger(1, 255);
  const alphabetEncoded = Array.from(new TextEncoder().encode(keys.alphabet), (v, i) =>
    v ^ ((alphaKey + (i + 1) * 31 + (i + 1) * (i + 1) * 7) % 256));

  // ---------- LAYER 0 ----------
  const layer0 = [
    `local __G=_G or {};local __GETF=__G[${enc('getfenv')}];__G=(__GETF and __GETF(1)) or __G;local __STR=__G[${enc('string')}];local __TAB=__G[${enc('table')}];local __TN=__G[${enc('tonumber')}];local __TO=__G[${enc('tostring')}];local __CONCAT=__TAB.concat;local __BYTE=__STR.byte;local __byte=__BYTE;local __CHAR=__STR.char;local __char=__CHAR;local __SUB=__STR.sub;local __envText=__TO(__G);local __runtimeSeed=0;for __si=1,#__envText do __runtimeSeed=(__runtimeSeed+__BYTE(__envText,__si)*__si)%255 end;__runtimeSeed=__runtimeSeed+1`,
    'local __BLOB={}',
    `local __cA=${luaQuotedStringLiteral(keys.puzzles.strings[0])}`,
    `local __cB=${luaQuotedStringLiteral(keys.puzzles.strings[1])}`,
    `local __cC=${luaQuotedStringLiteral(keys.puzzles.strings[2])}`,
    `local __cD=${luaQuotedStringLiteral(keys.puzzles.strings[3])}`,
    `local __sA=${keys.puzzles.exprs[0]}`,
    `local __sB=${keys.puzzles.exprs[1]}`,
    `local __sC=${keys.puzzles.exprs[2]}`,
    `local __sD=${keys.puzzles.exprs[3]}`,
    `local __KM=${luaByteStringLiteral(keys.capsule)}`,
    'return (function(...)'
  ];
  const l0frag = fragmentAssignments.filter((_, i) => i % 3 === 0);
  for (const fa of l0frag) layer0.splice(randomInteger(2, layer0.length - 2), 0, fa);
  layer0.splice(1, 0, buildRuntimePaddingBlock(rp));

  // ---------- LAYER 1 ----------
  const layer1 = [
    'local __floor=function(v)v=__TN(v) or 0;return v-(v%1) end',
    'local __max=function(a,b)if a>b then return a else return b end end',
    `local __BIT=__G[${enc('bit32')}] or __G[${enc('bit')}]`,
    'local __u32=function(v)return __floor(v)%4294967296 end',
    'local __fb=function(mode,a,b)a=__u32(a);b=__u32(b);local r,p=0,1;for i=1,32 do local x=a%2;local y=b%2;local z;if mode==1 then z=x~=y elseif mode==2 then z=x==1 and y==1 else z=x==1 or y==1 end;if z then r=r+p end;a=(a-x)/2;b=(b-y)/2;p=p*2 end;return r end',
    'local __x32=function(a,b)if __BIT and __BIT.bxor then return __BIT.bxor(__u32(a),__u32(b)) end;return __fb(1,a,b) end',
    'local __band=function(a,b)if __BIT and __BIT.band then return __BIT.band(__u32(a),__u32(b)) end;return __fb(2,a,b) end',
    'local __bor=function(a,b)if __BIT and __BIT.bor then return __BIT.bor(__u32(a),__u32(b)) end;return __fb(3,a,b) end',
    'local __bitnot=function(a)return -(__floor(__TN(a) or 0)+1) end',
    `local __POW={}do local p=1.0 for i=1,66 do __POW[i]=p;p=p*2.0 end end`,
    'local __shl,__shr',
    '__shl=function(a,n)n=__floor(__TN(n) or 0);if n<0 then return __shr(a,-n) end;if n>=64 then return 0 end;local v=__floor(__TN(a) or 0);return v*__POW[n+1] end',
    '__shr=function(a,n)n=__floor(__TN(n) or 0);if n<0 then return __shl(a,-n) end;if n>=64 then return 0 end;local v=__floor(__TN(a) or 0);if v<0 then v=v%18446744073709551616 end;return __floor(v/__POW[n+1]) end',
    `local __AE={${alphaEncoded.join(',')}};local __AC={};for __i=1,#__AE do __AC[__i]=__CHAR((__AE[__i]-${alphaShift}-__i*${alphaStep})%256) end;local __ALPHA=__CONCAT(__AC);__AE=nil;__AC=nil`,
    'local __K=function(t)local z={}for i=1,#t do z[i]=__SUB(__ALPHA,t[i],t[i])end return __CONCAT(z) end',
    `local __fail=__G[__K({${Array.from('error', ch => alphaIndex.get(ch)).join(',')}})]`,
    `local __mf=__G[__K({${Array.from('math', ch => alphaIndex.get(ch)).join(',')}})]`,
    `__floor=(__mf and __mf[__K({${Array.from('floor', ch => alphaIndex.get(ch)).join(',')}})]) or __floor`,
    `__max=(__mf and __mf[__K({${Array.from('max', ch => alphaIndex.get(ch)).join(',')}})]) or __max`,
    'local __err=function(t,k)local o={}for i=1,#t do local m=(k+i*73+i*i*19)%256;o[i]=__CHAR(__x32(t[i],m)) end;return __CONCAT(o) end',
    'local __rotl=function(v,n)n=n%32;v=__u32(v);if n==0 then return v end;local p=__POW[33-n];local hi=__floor(v/p);local lo=v-hi*p;return lo*__POW[n+1]+hi end',
    'local __arxhalf=function(w0,w1,w2,w3,rc1,rc2,rA,rB)w0=(w0+w1+rc1)%4294967296.0;w3=__rotl(__x32(w3,w0),rA);w2=(w2+w3+rc2)%4294967296.0;w1=__rotl(__x32(w1,w2),rB);return w0,w1,w2,w3 end',
    // canary nguyên vẹn của string.byte trước khi mở khóa
    `local __cs=0;for __i=1,#__cA do __cs=(__cs+__BYTE(__cA,__i)*__i)%99991 end;if __cs~=${canSum} then ${LUA_SILENT_DIE} end`,
    'local __KC={}for __i=1,12 do __KC[__i]=__BYTE(__KM,__i) end',
    capmBody,
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(i => `local __K${i}=__x32(__KC[${i}],__capm(${i}))`),
    '__KC=nil;__KM=nil;__capm=nil',
    // 3 vị từ danh tính khóa — chênh 1 bit cũng chết im
    'local __W0=(__K5+__K6*7919.0+13.0)%4294967296.0',
    'local __W1=(__K4*104729.0+__K5*227.0+5.0)%4294967296.0',
    'local __W2=(__K6*3571.0+__K7*101.0+3.0)%4294967296.0',
    'local __W3=(__K5*__K6+__K7*__K7+9973.0)%4294967296.0',
    `local __RC0=(__K1*40503.0+__K10*60737.0+1013904223.0)%4294967296.0`,
    `local __RC1=(__K2*2246822519.0%4294967296.0+__K11*461817.0+1997.0)%4294967296.0`,
    `local __RC2=(__K3*3266489917.0%4294967296.0+__K12*69069.0+668265263.0)%4294967296.0`,
    `local __RC3=(__K8*597399067.0+__K9*234521.0+951274213.0)%4294967296.0`,
    'local __RT1=4+__K10%26;local __RT2=4+__K11%26;local __RT3=4+__K12%26',
    'local __DSEED=(__K1*131.0+__K2*61.0+__K3*29.0+__K4*17.0+7.0)%65537.0',
    'local __c1A=3+2*(__K7%4);local __c2A=29+2*(__K10%28);local __P1A=11+2*(__K11%7);local __P2A=13+2*(__K12%9);local __P3A=17+2*(__K10%11)',
    `local __q1=(__W0*257.0+__W1*17.0+__W2*31.0+__W3)%65521.0;local __q2=((__W0*257.0)%65521.0+(__W1*17.0)%65521.0+(__W2*31.0)%65521.0+__W3)%65521.0;if __q1~=__q2 then ${LUA_SILENT_DIE} end`,
    `local __idt=(__K1*3.0+__K2)%7;if (__idt*12.0)%7~=(__idt*5.0)%7 then ${LUA_SILENT_DIE} end`,
    `if not (__DSEED>=0 and __DSEED<65537) then ${LUA_SILENT_DIE} end`,
    // probe tier-1: độ tin cậy của string/tonumber — hook lib = chết im
    `if __BYTE("AZ",1)~=65 or __BYTE("AZ",2)~=90 then ${LUA_SILENT_DIE} end`,
    `if __CHAR(72,73)~="HI" then ${LUA_SILENT_DIE} end`,
    `if __TN("10")~=10 or __TN("0x1F")~=31 then ${LUA_SILENT_DIE} end`,
    `for __ri=33,89,8 do if __BYTE(__CHAR(__ri),1)~=__ri then ${LUA_SILENT_DIE} end end`,
    // fingerprint executor (getgenv/hookfunction/...) → chết im
    `do local __XN={${['getgenv', 'getrawmetatable', 'setreadonly', 'hookfunction', 'hookmetamethod', 'newcclosure', 'checkcaller', 'getcallingscript', 'setclipboard', 'writefile', 'readfile'].map(n => enc(n)).join(',')}};for __xi=1,#__XN do if __G[__XN[__xi]]~=nil then ${LUA_SILENT_DIE} end end end`,
    `do local __DBG=__G[${enc('debug')}];if type(__DBG)=="table" and (__DBG[${enc('getupvalue')}] or __DBG[${enc('getlocal')}] or __DBG[${enc('setupvalue')}] or __DBG[${enc('upvalueid')}] or __DBG[${enc('getupvalues')}]) then ${LUA_SILENT_DIE} end end`,
    'local __poison=0',
    // probe thời gian (soft — chỉ nhiễm độc keystream codec, không chết)
    `do local __OSB=__G[${enc('os')}];local __OSC=(type(__OSB)=="table" and __OSB[${enc('clock')}]) or nil;if __OSC then local __t0=__OSC();local __acc=0;for __ti=1,1500 do __acc=(__acc+__ti*7)%991 end;if __OSC()-__t0>0.75 then __poison=(__poison+83)%256 end end end`,
    `local __ksb=function(b)local mix=(b*65579.0)%4294967296.0;local x2=(__W2+mix)%4294967296.0;local nn=(b*2654435761.0)%4294967296.0;local x0,x1,x2,x3=__W0,__W1,x2,__x32(__W3,nn);local y0,y1,y2,y3=x0,x1,x2,x3;x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC0,__RC1,__RT1,__RT2);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC2,__RC3,__RT3,__RT1);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC0,__RC1,__RT1,__RT2);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC2,__RC3,__RT3,__RT1);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC0,__RC1,__RT1,__RT2);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC2,__RC3,__RT3,__RT1);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC0,__RC1,__RT1,__RT2);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC2,__RC3,__RT3,__RT1);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC0,__RC1,__RT1,__RT2);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC2,__RC3,__RT3,__RT1);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC0,__RC1,__RT1,__RT2);x0,x1,x2,x3=__arxhalf(x0,x1,x2,x3,__RC2,__RC3,__RT3,__RT1);x0=(x0+y0)%4294967296.0;x1=(x1+y1)%4294967296.0;x2=(x2+y2)%4294967296.0;x3=(x3+y3)%4294967296.0;local ks={};local tt={x0,x1,x2,x3};for i=1,4 do local w=tt[i];ks[(i-1)*4+1]=__floor(w)%256;ks[(i-1)*4+2]=__floor(w/256)%256;ks[(i-1)*4+3]=__floor(w/65536)%256;ks[(i-1)*4+4]=__floor(w/16777216)%256 end;return ks end`,
    'return (function(...)'
  ];
  const l1frag = fragmentAssignments.filter((_, i) => i % 3 === 1);
  for (const fa of l1frag) layer1.splice(randomInteger(10, layer1.length - 2), 0, fa);
  layer1.splice(randomInteger(6, 10), 0, buildRuntimePaddingBlock(rp));

  // ---------- LAYER 2 ----------
  const layer2 = [
    `local __unpack=(__TAB and __TAB[${enc('unpack')}]) or __G[${enc('unpack')}]`,
    `local __select=__G[${enc('select')}];local __pairs=__G[${enc('pairs')}]`,
    `local __typeTable=${enc('table')}`,
    `local __NF=${luaQuotedStringLiteral(NF)};local __VBOX=${luaQuotedStringLiteral(VBOX)};local __VTAG={}`,
    `local __pack=function(...)return {[__NF]=__select('#',...),...} end`,
    'local __env=__G',
    `if type(__env)~="table" then ${LUA_SILENT_DIE} end`,
    'local __K=nil;__ALPHA=nil',
    // sbox inverse + alphabet cho lớp base94
    `local __SINV={};local __SI={${sboxEncoded.join(',')}};for __i=1,256 do local __m=(${sboxKey}+__i*37+__i*__i*11)%256;__SINV[__i]=__x32(__SI[__i],__m) end;__SI=nil`,
    `local __PA={${alphabetEncoded.join(',')}};local __AP={};for __i=1,#__PA do local __m=(${alphaKey}+__i*31+__i*__i*7)%256;__AP[__i]=__CHAR(__x32(__PA[__i],__m)) end;local __ALPH=__CONCAT(__AP);__PA=nil;__AP=nil`,
    'local __ALOOK={}for __i=1,#__ALPH do __ALOOK[__SUB(__ALPH,__i,__i)]=__i-1 end',
    // codec inverse sbox (__SINV_C) + bộ giải codec của build
    `local __SINV_C={};local __SCI={${codecSboxEncoded.join(',')}};for __i=1,256 do local __m=(${codecSboxKey}+__i*41+__i*__i*13)%256;__SINV_C[__i]=__x32(__SCI[__i],__m) end;__SCI=nil`,
    decLines,
    // giải payload → __RAW (byte string, từng segment vẫn còn mã hóa XOR)
    'local __PAYL=__CONCAT(__BLOB);__BLOB=nil',
    'local __dec={};local __pi=0;local __dprev=__DSEED;local __ksCache=nil;local __ksBIdx=-1',
    'for __i=1,#__PAYL,2 do',
    'local __hc=__ALOOK[__SUB(__PAYL,__i,__i)];local __lc=__ALOOK[__SUB(__PAYL,__i+1,__i+1)]',
    `if __hc==nil or __lc==nil then ${LUA_SILENT_DIE} end`,
    'local __packed=__hc*94+__lc;local __s=__SINV[(__packed%256)+1]',
    `if __s==nil then ${LUA_SILENT_DIE} end`,
    '__pi=__pi+1',
    'local __bIdx=__floor((__pi-1)/16)',
    'if __bIdx~=__ksBIdx then __ksCache=__ksb(__bIdx);__ksBIdx=__bIdx end',
    'local __d=(__s-__ksCache[((__pi-1)%16)+1])%256',
    'local __p1=__pi',
    'local __mm=(__K1*__c1A+((__p1%65536)*__c2A)%256+((__p1%251)*(__p1%251))%251*__K2)%256',
    'local __plain=(__d-__mm-__dprev)%256',
    '__dprev=(__dprev*3.0+__d*__P1A+__s*__P2A+__p1*__P3A)%65537.0',
    '__dec[__pi]=__CHAR(__plain)',
    'end',
    'local __RAW=__CONCAT(__dec);__dec=nil;__PAYL=nil;__SINV=nil;__ALOOK=nil;__ALPH=nil;__ksCache=nil;__ksBIdx=nil;__ksb=nil',
    // header: segCount, len+mac từng seg, xoredLen, ckA, ckB
    'local __cur=1',
    'local function __rv()local v=0;local s=1;while true do local b=__BYTE(__RAW,__cur);if not b then ' + LUA_SILENT_DIE + ' end;__cur=__cur+1;v=v+(b%128)*s;if b<128 then return v end;s=s*128;if s>9007199254740992 then ' + LUA_SILENT_DIE + ' end end end',
    `local segCount=__rv()`,
    'local __lens={};local __macs={}',
    'for __i=1,segCount do __lens[__i]=__rv();__macs[__i]=__rv() end',
    'local __xoredLen=__rv()',
    'local __ckA=__rv();local __ckB=__rv()',
    'local __xorStart=__cur',
    // checksum toàn vùng XOR (khóa theo 12 byte capsule; W1 = K1 của lịch khóa)
    `local __ph1=(__K3*257.0+__K4*17.0+__K5*31.0+__K6)%2147483647.0;local __ph2=(__K1*4099.0+__K2*131.0+__W1%1000003.0+__K8)%2147483629.0`,
    'for __i=1,__xoredLen do local __v=__BYTE(__RAW,__xorStart+__i-1);__ph1=(__ph1*65599.0+__v+__K1+((__i%251)*__K2))%2147483647.0;__ph2=(__ph2*131071.0+(__v+1.0)*((__i%65521)+1.0)+__K9+((__i%251)*__K6))%2147483629.0 end',
    `if __ph1~=${encodeNumberExpression(ckA, rp)} or __ph2~=${encodeNumberExpression(ckB, rp)} then ${LUA_SILENT_DIE} end`,
    'local __SEGOFF={};__SEGOFF[1]=0',
    'for __i=2,segCount do __SEGOFF[__i]=__SEGOFF[__i-1]+__lens[__i-1] end',
    // parser prototype từ text đã giải XOR
    'local function __rp(text)',
    'local cur=1',
    'local function rv()local v=0;local s=1;while true do local b=__BYTE(text,cur);if not b then ' + LUA_SILENT_DIE + ' end;cur=cur+1;v=v+(b%128)*s;if b<128 then return v end;s=s*128;if s>9007199254740992 then ' + LUA_SILENT_DIE + ' end end end',
    'local function rb()local n=rv();if n>cur and n-cur+1>#text then ' + LUA_SILENT_DIE + ' end;local v=__SUB(text,cur,cur+n-1);cur=cur+n;return v end',
    'local p={rv(),rv(),rv(),rv()~=0,{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}}',
    'local uc=rv();if uc>65535 then ' + LUA_SILENT_DIE + ' end',
    'for i=1,uc do p[5][i]={rv(),rv()} end',
    'local fr=rv();if fr>65535 then ' + LUA_SILENT_DIE + ' end',
    'for i=1,fr do p[15][rv()]=true end',
    'local ic=rv();if ic>1000000 then ' + LUA_SILENT_DIE + ' end',
    'local roll=__K7',
    'for i=1,ic do',
    'local pos=i;local raw=rv()',
    'local key=(__K3+pos*31+__K4*7+roll)%256',
    'local op=__x32(raw,key);roll=(raw+roll*17+pos)%256',
    'p[6][i]=raw;p[20][i]=op',
    'for j=1,8 do local mask=(__K3+pos*37+__K4+j*53+pos*(j-1)*7)%256;p[6+j][i]=__x32(rv(),mask) end',
    'end',
    `local cc=rv();if cc>1000000 then ${LUA_SILENT_DIE} end`,
    'for i=1,cc do local k=rv()',
    'if k==1 then local nc=rv();if nc>9007199254740992 then ' + LUA_SILENT_DIE + ' end;local chs={}for z=1,nc do chs[z]=rb() end;p[17][i]={1,chs}',
    `elseif k==2 then local nb=rb();local num=__TN(__DEC({nb},i));if num==nil then ${LUA_SILENT_DIE} end;p[17][i]={2,num}`,
    `elseif k==3 then local bv=rv();local dec=__DEC({__CHAR(bv)},i);p[17][i]={3,__BYTE(dec,1)==1}`,
    'elseif k==0 then p[17][i]={0}',
    `else ${LUA_SILENT_DIE} end end`,
    `local fch=rv();if fch>65535 then ${LUA_SILENT_DIE} end`,
    'for i=1,fch do p[18][i]=rv() end',
    `local gc=rv();if gc~=ic then ${LUA_SILENT_DIE} end`,
    'for i=1,gc do p[16][i]=rv() end',
    'return p end',
    // selfGuard — kiểm tra cấu trúc + guards + per-op check lúc parse
    `local __knownVMOps=${knownOpsLua}`,
    `local __vmRegisterFields=${regFieldsLua}`,
    `local __CK=${ckLuaText}`,
    'local function __validInteger(v,lo,hi)return type(v)=="number" and v%1==0 and v>=lo and v<=hi end',
    'local __SMP=' + samplePrime,
    'local __pcycle=0',
    'local function __selfGuard(p,d,parentMax,parentUpv)',
    'd=(d or 0)+1;if d>128 or type(p)~="table" or not __validInteger(p[1],0,65535) or not __validInteger(p[2],0,1000000) or not __validInteger(p[3],0,p[2]) or p[2]<p[3]+p[1] or type(p[4])~="boolean" then ' + LUA_SILENT_DIE + ' end',
    'for j=5,20 do if type(p[j])~="table" then ' + LUA_SILENT_DIE + ' end end',
    'local n=#p[6];if n>1000000 then ' + LUA_SILENT_DIE + ' end',
    'for j=7,14 do if #p[j]~=n then ' + LUA_SILENT_DIE + ' end end',
    'if #p[16]~=n or #p[20]~=n or #p[5]>65535 or #p[17]>1000000 or #p[18]>65535 then ' + LUA_SILENT_DIE + ' end',
    'for i=1,#p[5] do local u=p[5][i];if type(u)~="table" or not __validInteger(u[1],0,1) or not __validInteger(u[2],1,9007199254740991) then ' + LUA_SILENT_DIE + ' end;if u[1]==0 and parentMax and u[2]>parentMax then ' + LUA_SILENT_DIE + ' end;if u[1]==1 and parentUpv and u[2]>parentUpv then ' + LUA_SILENT_DIE + ' end end',
    'for reg,flag in __pairs(p[15]) do if not __validInteger(reg,1,p[2]) or flag~=true then ' + LUA_SILENT_DIE + ' end end',
    'for i=1,#p[17] do local c=p[17][i];if type(c)~="table" or not __validInteger(c[1],0,3) then ' + LUA_SILENT_DIE + ' end;if c[1]==1 then if type(c[2])~="table" then ' + LUA_SILENT_DIE + ' end;for z=1,#c[2] do if type(c[2][z])~="string" then ' + LUA_SILENT_DIE + ' end end elseif c[1]==2 and type(c[2])~="number" then ' + LUA_SILENT_DIE + ' elseif c[1]==3 and type(c[2])~="boolean" then ' + LUA_SILENT_DIE + ' end end',
    'local roll=__K7',
    'for i=1,n do',
    'local raw=p[6][i];if not __validInteger(raw,0,255) then ' + LUA_SILENT_DIE + ' end',
    'for j=7,14 do if not __validInteger(p[j][i],0,9007199254740991) then ' + LUA_SILENT_DIE + ' end end',
    'local key=(__K3+(i*31+__K4*7+roll)%256);key=key%256',
    'local op=__x32(raw,key);roll=(raw+roll*17+i)%256',
    'if p[20][i]~=op or not __knownVMOps[op] then ' + LUA_SILENT_DIE + ' end',
    'local guard=(raw*31+i*79+__K8*97+__K9*101+(p[7][i]%65521)*17+(p[8][i]%65521)*23+(p[9][i]%65521)*43+(p[10][i]%65521)*59+(p[11][i]%65521)*61+(p[12][i]%65521)*67+(p[13][i]%65521)*71+(p[14][i]%65521)*73)%65521',
    'if p[16][i]~=guard then ' + LUA_SILENT_DIE + ' end',
    'local rf=__vmRegisterFields[op]',
    'if rf then for z=1,#rf do local idx=rf[z];local v=p[6+idx][i];if v>p[2] then ' + LUA_SILENT_DIE + ' end end end',
    'local ck=__CK[op]',
    'if ck then ck(p,i,n,p[2]) end',
    'end',
    'for i=1,#p[18] do local cid=p[18][i];if not __validInteger(cid,0,segCount-1) then ' + LUA_SILENT_DIE + ' end end',
    'return true end',
    // segment loader (LAZY): chỉ giải phóng plaintext một nét khi parse
    'local __PT={}',
    'local function __segbyte(id,o)return (__K12*((id%251)+7)+o*61+id*13+((o*o)%251)*7)%256 end',
    'local function __rs(id,parentMax,parentUpv)',
    'local got=__PT[id];if got then return got end',
    `if type(id)~="number" or id<0 or id>=segCount or id%1~=0 then ${LUA_SILENT_DIE} end`,
    'local ln=__lens[id+1]',
    'local base=__xorStart+__SEGOFF[id+1]',
    'if base+ln-1>#__RAW then ' + LUA_SILENT_DIE + ' end',
    'local plain={}',
    'for o=1,ln do plain[o]=__CHAR(__x32(__BYTE(__RAW,base+o-1),__segbyte(id,o-1))) end',
    'local text=__CONCAT(plain);plain=nil',
    'local mac=(__K12*95279.0+id*63689.0+5501.0)%2147483647.0',
    'for o=1,ln do mac=(mac*6367.0+__BYTE(text,o)+((o*131)%65521))%2147483647.0 end',
    'mac=(mac+ln*17.0)%2147483647.0',
    `if mac~=__macs[id+1] then ${LUA_SILENT_DIE} end`,
    'local p=__rp(text)',
    '__selfGuard(p,nil,parentMax,parentUpv)',
    '__PT[id]=p',
    'text=nil',
    'return p end',
    'local __PROGRAM=__rs(0)',
    // hash toàn vẹn root sau parse (mirror calculateRootHash phía JS)
    'local function __hash(p)',
    'local h=5381.0',
    'local function add(v)h=(h*33.0+((v%2147483647.0)+2147483647.0)%2147483647.0)%2147483647.0 end',
    'add(p[1]);add(p[2]);add(p[3]);add(p[4] and 1 or 0)',
    'for i=1,#p[5] do add(p[5][i][1]);add(p[5][i][2]) end',
    'local fr=0;for reg=1,p[2] do if p[15][reg] then fr=fr+1 end end;add(fr)',
    'for reg=1,p[2] do if p[15][reg] then add(reg) end end',
    'local roll=__K7',
    'for i=1,#p[6] do',
    'local key=(__K3+(i*31+__K4*7+roll)%256);key=key%256',
    'local enc=p[6][i];roll=(enc+roll*17+i)%256',
    'add(enc)',
    'for j=7,14 do add(p[j][i]) end',
    'end',
    'for i=1,#p[17] do local it=p[17][i];add(it[1]);if it[1]==1 then for pc2=1,#it[2] do local pt=it[2][pc2];for bi=1,#pt do add(__BYTE(pt,bi)) end end elseif it[1]==2 then add(it[2]) elseif it[1]==3 then add(it[2] and 1 or 0) end end',
    'add(#p[18])',
    'return h end',
    `if __hash(__PROGRAM)~=${encodeNumberExpression(integrityHash, rp)} then ${LUA_SILENT_DIE} end`,
    '__selfGuard(__PROGRAM,nil,nil,nil)',
    '__rv=nil;__ph1=nil;__ph2=nil',
    'local __zx=0;local __faux=13',
    'local function __VM(__p,__arguments,__up,...)',
    'local __r={};local __pc=1',
    `local __argCount=__select('#',...);local __varargCount=__max(0,__argCount-__p[1]);local __varargs={[__NF]=__varargCount};for __i=1,__varargCount do __varargs[__i]=__select(__i+__p[1],...) end;__up=__up or {}`,
    'for __i=1,__p[1] do __set(__r,__i+__p[3],__arguments[__i]) end',
    dispatch.prelude,
    'while true do',
    'local __pcIdx=__pc;local __opRaw=__p[6][__pcIdx];if not __opRaw then return end;__pc=__pcIdx+1',
    'local __op=__p[20][__pcIdx]',
    'local __a=__p[7][__pcIdx] or 0;local __b=__p[8][__pcIdx] or 0;local __c=__p[9][__pcIdx] or 0;local __d=__p[10][__pcIdx] or 0',
    'local __e=__p[11][__pcIdx] or 0;local __f=__p[12][__pcIdx] or 0;local __g=__p[13][__pcIdx] or 0;local __h=__p[14][__pcIdx] or 0',
    'local __fg=(__opRaw*31+__pcIdx*79+__K8*97+__K9*101+(__a%65521)*17+(__b%65521)*23+(__c%65521)*43+(__d%65521)*59+(__e%65521)*61+(__f%65521)*67+(__g%65521)*71+(__h%65521)*73)%65521',
    `if __p[16][__pcIdx]~=__fg then ${LUA_SILENT_DIE} end`,
    'if __pcIdx%__SMP==0 then __pcycle=(__pcycle+1)%3;if __pcycle==0 then if __BYTE(__CHAR(77),1)~=77 then ' + LUA_SILENT_DIE + ' end elseif __pcycle==1 then if __BYTE("Qz",2)~=122 then ' + LUA_SILENT_DIE + ' end elseif type(__env)~="table" then ' + LUA_SILENT_DIE + ' end end',
    dispatch.loop,
    'end end',
    'return __VM(__PROGRAM,{}, {},...)'
  ];
  // __set/__get/__read + khai báo sớm __DEC cần trước mọi handler
  layer2.splice(7, 0,
    'local function __get(r,idx)local c=r[idx];if c then return c[1] end;return nil end',
    'local function __set(r,idx,v)local c=r[idx];if c then c[1]=v else r[idx]={v} end end',
    'local __DEC',
    'local function __read(p,idx)local it=p[17][idx];if not it then return nil end;local k=it[1];if k==1 then local c=p[19][idx];if c then return c end;c=__DEC(it[2],idx);p[19][idx]=c;return c elseif k==2 or k==3 then return it[2] end;return nil end');
  const l2frag = fragmentAssignments.filter((_, i) => i % 3 === 2);
  for (const fa of l2frag) layer2.splice(randomInteger(4, 10), 0, fa);
  layer2.splice(layer2.length - 2, 0, buildRuntimePaddingBlock(rp));

  const runtimeSrc = [...layer0, ...layer1, ...layer2, 'end)(...)', 'end)(...)'].join('\n');
  const renamed = renameSymbols(runtimeSrc);
  return '-- Obfuscator by tdev v2.0.0 [thodev.site]\nreturn (function(...) ' + renamed + ' end)(...)';
}
// ============================================================
// SYMBOL RENAMER v2 — 4 phong cách tên ngẫu nhiên mỗi ký hiệu, mọi định
// danh của runtime đều được đổi (kể cả __xxx nội bộ), chống nhận diện
// bằng thống kê tên. Giữ nguyên: từ khóa, _G, type, và tên property.
// ============================================================
const RENAMER_WORDS = [
  'vessel', 'kernel', 'matrix', 'signal', 'cipher', 'vector', 'pixel', 'sonic',
  'lunar', 'orbit', 'delta', 'nova', 'pixel', 'flux', 'prism', 'vertex',
  'cobalt', 'quartz', 'zephyr', 'onyx', 'torch', 'sable', 'ridge', 'ember',
  'harbor', 'cobble', 'drift', 'anchor', 'fable', 'garnet', 'hollow', 'ivory',
  'jigsaw', 'krypton', 'lattice', 'mosaic', 'nectar', 'opal', 'pivot', 'quiver'
];

function renameSymbols(src) {
  const kw = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while', 'continue']);
  const gl = new Set(['_G', 'type', 'string']);
  const renamed = new Map();
  const used = new Set([...kw, ...gl]);

  function newName() {
    let c;
    do {
      const style = randomInteger(0, 3);
      if (style === 0) {
        const first = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
        const rest = first + '0123456789_';
        const len = randomInteger(7, 14);
        let name = first[randomInteger(0, first.length - 1)];
        for (let i = 1; i < len; i++) name += rest[randomInteger(0, rest.length - 1)];
        c = name;
      } else if (style === 1) {
        const hexChars = '0123456789abcdefABCDEF';
        const len = randomInteger(4, 9);
        let name = '__' + hexChars[randomInteger(0, hexChars.length - 1)] + hexChars[randomInteger(0, hexChars.length - 1)];
        for (let i = 0; i < len; i++) name += hexChars[randomInteger(0, hexChars.length - 1)];
        if (randomInteger(0, 1) === 0) name += '_' + randomInteger(10, 99);
        c = name;
      } else if (style === 2) {
        c = RENAMER_WORDS[randomInteger(0, RENAMER_WORDS.length - 1)] +
          RENAMER_WORDS[randomInteger(0, RENAMER_WORDS.length - 1)].charAt(0).toUpperCase() +
          RENAMER_WORDS[randomInteger(0, RENAMER_WORDS.length - 1)].slice(1) +
          randomInteger(10, 999);
      } else {
        const mid = '_'.repeat(randomInteger(2, 6));
        const tail = 'xqzkjvw'.charAt(randomInteger(0, 6));
        const len = randomInteger(3, 8);
        let name = '_' + tail + mid;
        const rest = 'abcdefghijklmnopqrstuvwxyz0123456789';
        for (let i = 0; i < len; i++) name += rest[randomInteger(0, rest.length - 1)];
        c = name;
      }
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
// PIPELINE v3 — obfuscateLua(source, options)
// options.runtimeProtection (mặc định true): bật toàn bộ lớp anti-tamper,
// probe hai lớp, poison và fingerprint executor.
// ============================================================
function createRandomOpcodeMap(names) {
  const avail = Array.from({ length: 256 }, (_, i) => i);
  for (let i = avail.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [avail[i], avail[j]] = [avail[j], avail[i]];
  }
  const m = {};
  names.forEach((n, i) => { m[n] = avail[i]; });
  return m;
}

function randomKeyWord() {
  const base = ['kx', 'vf', 'qz', 'wm', 'jt', 'rz', 'pk', 'bx', 'hn', 'ld'];
  return base[randomInteger(0, base.length - 1)] + randomInteger(100, 99999) + String.fromCharCode(97 + randomInteger(0, 25));
}

export function obfuscateLua(source, options = {}) {
  const opts = options || {};
  const tokens = tokenizeLua(source);
  const parser = new LuaParser(tokens);
  const ast = parser.parse();
  const compiler = new LuaBytecodeCompiler();
  for (const stmt of ast.body) compiler.compileStmt(stmt);
  const prototype = compiler.compileFunction();
  randomizeRegisterLayout(prototype);
  const fusion = createFusionRegistry();
  fuseSuperops(prototype, fusion, { density: 0.26 + Math.random() * 0.08 });
  injectJunkCode(prototype);
  buildDecoyPrototypes(prototype, randomInteger(4, 11));
  const allNames = [...VM_OPCODE_NAMES, ...fusion.types.map(t => t.name)];
  const opcodeMap = createRandomOpcodeMap(allNames);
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
    kTen: randomInteger(1, 255),
    kEleven: randomInteger(1, 255),
    kTwelve: randomInteger(1, 255),
    payloadSBox: createPayloadSBox(),
    alphabet: createPayloadAlphabet(),
    puzzles,
    seeds,
    countField: randomKeyWord(),
    boxField: randomKeyWord()
  };
  keys.codec = createCodecRecipes();
  keys.codec.sbox = createPayloadSBox();
  keys.capsule = createKeyCapsule(keys, seeds);
  keys.stream = makeStreamKeys(keys);
  return generateLuaRuntime(prototype, opcodeMap, fusion, keys, { runtimeProtection: opts.runtimeProtection !== false });
}
