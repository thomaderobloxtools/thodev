// obf/front-core.js - random/utf8 utilities, Lua lexer, parser and constant folding
// (extracted from the 1.0.1 core rewrite; behaviour identical to the pre-split monolith)


// ============================================================
// UTILS
// ============================================================
export const RANDOM_WORD_POOL = new Uint32Array(4096);
export let randomWordCursor = RANDOM_WORD_POOL.length;

export function nextSecureRandomWord() {
  if (randomWordCursor >= RANDOM_WORD_POOL.length) {
    if (globalThis.crypto && globalThis.crypto.getRandomValues) {
      globalThis.crypto.getRandomValues(RANDOM_WORD_POOL);
    } else {
      randomFillSync(RANDOM_WORD_POOL);
    }
    randomWordCursor = 0;
  }
  return RANDOM_WORD_POOL[randomWordCursor++];
}

export function randomInteger(min, max) {
  const span = max - min + 1;
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || span <= 0 || span > 0x100000000) {
    throw new RangeError('Invalid secure random integer range.');
  }
  const range = 0x100000000;
  const limit = Math.floor(range / span) * span;
  let value;
  do {
    value = nextSecureRandomWord();
  } while (value >= limit);
  return min + (value % span);
}

export function xorByte(a, b) {
  return (a ^ b) & 255;
}

export function xorInt(a, b) {
  const low = ((a % 4294967296) ^ (b % 4294967296)) >>> 0;
  const high = (Math.floor(a / 4294967296) ^ Math.floor(b / 4294967296)) >>> 0;
  return high * 4294967296 + low;
}

export function createMaskedWordSchedule(words) {
  if (!Array.isArray(words) || words.length < 1 || words.length > 32 ||
      words.some(value => !Number.isSafeInteger(value) || value < 0 || value > 0xffffffff)) {
    throw new TypeError('ChaCha word schedule must contain unsigned 32-bit words.');
  }

  const order = Array.from({ length: words.length }, (_, index) => index + 1);
  for (let index = order.length - 1; index > 0; index--) {
    const other = randomInteger(0, index);
    [order[index], order[other]] = [order[other], order[index]];
  }

  const masks = Array.from({ length: words.length }, () => randomInteger(0, 0xffffffff));
  const masked = order.map((sourceIndex, slot) => xorInt(words[sourceIndex - 1], masks[slot]));
  return { masked, masks, order };
}

export function stringToUtf8Bytes(s) {
  // Chuỗi trong pipeline là byte-string từ lexer (mã 0-255) — charCodeAt là đúng;
  // dùng cho fold '#' (byte length) và hằng số number (ASCII)
  return Array.from(s, c => c.charCodeAt(0));
}

export function unicodeTextToLuaByteString(s) {
  const b = new TextEncoder().encode(s);
  return Array.from(b, x => String.fromCharCode(x)).join('');
}

export class LuaToolError extends Error {
  constructor(msg, line, col, tokenType = null, tokenValue = null) {
    super(msg);
    this.name = 'LuaToolError';
    this.line = line || 1;
    this.column = col || 1;
    this.tokenType = tokenType;
    this.tokenValue = tokenValue;
  }
}

export function raiseTokenError(tok, msg) {
  throw new LuaToolError(msg, tok.line, tok.col, tok.type || null, tok.raw ?? tok.value ?? null);
}

// ============================================================
// LEXER
// ============================================================
export const LUA_KEYWORDS = new Set([
  'and','break','do','else','elseif','end','false','for','function',
  'if','in','local','nil','not','or','repeat','return','then','true','until','while'
]);

export const LUA_OPERATORS = [
  '...','//=','..=','+=','-=','*=','/=','%=','^=','//','..','==','~=','<=','>=',
  '<<','>>','::','->','+','-','*','/','%','^','#','<','>','=','(',')','{','}',
  '[',']',';',':',',','.','&','|','~','?','!','@','@'
];

export function decodeQuotedLuaString(raw, token) {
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

export function parseLuaNumber(raw, token) {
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

export function normalizeLuaLanguage(value) {
  const mode = String(value == null ? 'auto' : value).trim().toLowerCase();
  if (mode === 'luau' || mode === 'roblox') return 'luau';
  if (['luajit','luajit21','lua-jit','lua jit'].includes(mode)) return 'luajit';
  if (['lua55','lua5.5','5.5'].includes(mode)) return 'lua55';
  if (['lua54','lua5.4','5.4'].includes(mode)) return 'lua54';
  if (['lua53','lua5.3','5.3'].includes(mode)) return 'lua53';
  if (['lua52','lua5.2','5.2'].includes(mode)) return 'lua52';
  if (['lua','lua51','lua5.1','5.1','lua5x','lua5.x','5.x','lua5'].includes(mode)) return 'lua51';
  return 'auto';
}

export function detectLuauSyntax(tokens) {
  const sig = tokens.filter(t => t.type !== 'WS' && t.type !== 'COMMENT' && t.type !== 'EOF');
  const compound = new Set(['+=','-=','*=','/=','%=','^=','..=','//=']);
  const isId = t => !!t && t.type === 'IDENTIFIER';
  const isValue = (t, value) => !!t && t.value === value;

  for (let i = 0; i < sig.length; i++) {
    const t = sig[i], next = sig[i + 1], after = sig[i + 2];
    if (t.value === '@') return t;
    if (isValue(t, 'const') && (isValue(next, 'function') || (isId(next) && ['=', ':', ','].includes(after?.value)))) return t;
    if (isValue(t, 'type') && isValue(next, 'function')) return t;
    if (isValue(t, 'export') && isValue(next, 'type') && isValue(after, 'function')) return t;
    const labelOpen = t.value === '::' && next?.type === 'IDENTIFIER' && after?.value === '::' &&
      (!sig[i - 1] || sig[i - 1].line < t.line || [';', 'then', 'do', 'else', 'elseif'].includes(sig[i - 1].value));
    const labelClose = t.value === '::' && sig[i - 1]?.type === 'IDENTIFIER' && sig[i - 2]?.value === '::';
    const isLabel = labelOpen || labelClose;
    if ((compound.has(t.value) && !(t.value === '::' && isLabel)) || t.value === '->' || t.value === '@' || t.type === 'INTERPOLATED') return t;
    if (t.value === '::' && !isLabel) return t;

    if (isValue(t, 'local') && isId(next) && isValue(after, ':')) return after;
    if (isValue(t, 'for') && isId(next) && isValue(after, ':')) return after;

    if (isValue(t, 'type') && isId(next) && (isValue(after, '=') || isValue(after, '<'))) return t;
    if (isValue(t, 'export') && isValue(next, 'type') && isId(after)) {
      const aliasEnd = sig[i + 3];
      if (isValue(aliasEnd, '=') || isValue(aliasEnd, '<')) return t;
    }

    if (isValue(t, 'function')) {
      let j = i + 1;
      while (j < sig.length && !isValue(sig[j], '(') && !isValue(sig[j], ';') && sig[j].line === t.line) {
        if (isValue(sig[j], '<')) return sig[j];
        if (sig[j].type === 'KEYWORD' && !['end'].includes(sig[j].value)) break;
        j++;
      }
      if (isValue(sig[j], '(')) {
        let depth = 0, close = -1;
        for (let k = j; k < sig.length; k++) {
          if (isValue(sig[k], '(')) depth++;
          else if (isValue(sig[k], ')')) {
            depth--;
            if (depth === 0) { close = k; break; }
          }
          if (isValue(sig[k], ';') && depth === 0) break;
        }
        if (close > j) {
          for (let k = j + 1; k < close; k++) {
            if (isValue(sig[k], ':') && isId(sig[k - 1])) return sig[k];
          }
          if (isValue(sig[close + 1], ':')) return sig[close + 1];
        }
      }
    }

    if (isValue(t, 'if') && next) {
      const prev = sig[i - 1];
      if (!prev || ['=', 'return', '(', '{', '[', ','].includes(prev.value)) return t;
    }

    if (isValue(t, 'continue')) {
      const prev = sig[i - 1], afterContinue = next;
      const atStatementStart = !prev ||
        [';', 'then', 'do', 'else', 'elseif', 'end', 'repeat'].includes(prev.value) ||
        (t.line > prev.line);
      const looksLikeIdentifier = afterContinue && ['(', '=', '.', ':', ',', '['].includes(afterContinue.value);
      if (atStatementStart && !looksLikeIdentifier) return t;
    }
  }
  return null;
}

export function detectLuaDialect(tokens) {
  const sig = tokens.filter(t => t.type !== 'WS' && t.type !== 'COMMENT' && t.type !== 'EOF');
  if (sig.some((t, i) => ['ffi','jit'].includes(t.value) && ['.', ':'].includes(sig[i + 1]?.value))) return 'luajit';
  if (detectLuauSyntax(tokens)) return 'luau';
  if (sig.some((t, i) =>
    (t.value === 'global' && (sig[i + 1]?.type === 'IDENTIFIER' || ['<','*'].includes(sig[i + 1]?.value))) ||
    (t.value === '...' && sig[i + 1]?.type === 'IDENTIFIER')
  )) return 'lua55';
  if (sig.some((t, i) => t.value === '<' && ['const','close'].includes(sig[i + 1]?.value) && sig[i + 2]?.value === '>')) return 'lua54';
  if (sig.some(t => ['//','&','|','<<','>>'].includes(t.value))) return 'lua53';
  if (sig.some((t, i) =>
    (t.value === 'goto' && sig[i + 1]?.type === 'IDENTIFIER') ||
    (t.value === '::' && sig[i + 1]?.type === 'IDENTIFIER' && sig[i + 2]?.value === '::')
  )) return 'lua52';
  return 'lua51';
}

export function skipLuaQuotedRegion(source, pos, quote) {
  pos++;
  while (pos < source.length) {
    const ch = source[pos++];
    if (ch === '\\') {
      if (pos < source.length) {
        if (source[pos] === '\r' && source[pos + 1] === '\n') pos += 2;
        else pos++;
      }
    } else if (ch === quote) return pos;
  }
  return -1;
}

export function skipLuaLongRegion(source, pos) {
  const open = source.slice(pos).match(/^\[(=*)\[/);
  if (!open) return -1;
  const close = ']' + open[1] + ']';
  const end = source.indexOf(close, pos + open[0].length);
  return end < 0 ? -1 : end + close.length;
}

export function skipLuauBacktickRegion(source, pos) {
  pos++;
  while (pos < source.length) {
    const ch = source[pos++];
    if (ch === '\\') {
      if (pos < source.length) {
        if (source[pos] === '\r' && source[pos + 1] === '\n') pos += 2;
        else pos++;
      }
    } else if (ch === '`') return pos;
  }
  return -1;
}

export function findInterpolationExpressionEnd(source, start) {
  let pos = start + 1;
  let depth = 1;
  while (pos < source.length) {
    const ch = source[pos];
    if (ch === "'" || ch === '"') {
      const end = skipLuaQuotedRegion(source, pos, ch);
      if (end < 0) return -1;
      pos = end;
      continue;
    }
    if (ch === '`') {
      const end = skipLuauBacktickRegion(source, pos);
      if (end < 0) return -1;
      pos = end;
      continue;
    }
    if (ch === '-' && source[pos + 1] === '-') {
      const longEnd = skipLuaLongRegion(source, pos + 2);
      if (longEnd >= 0) { pos = longEnd; continue; }
      const nl = source.indexOf('\n', pos + 2);
      pos = nl < 0 ? source.length : nl + 1;
      continue;
    }
    if (ch === '[') {
      const longEnd = skipLuaLongRegion(source, pos);
      if (longEnd >= 0) { pos = longEnd; continue; }
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return pos;
    }
    pos++;
  }
  return -1;
}

export function readLuauInterpolatedString(source, start, line, col) {
  let pos = start + 1;
  let literal = '';
  const parts = [];
  const flush = () => {
    if (literal.length) { parts.push({ kind: 'text', value: literal }); literal = ''; }
  };
  while (pos < source.length) {
    const ch = source[pos];
    if (ch === '`') {
      flush();
      return { end: pos + 1, parts };
    }
    if (ch === '\n' || ch === '\r') throw new LuaToolError('Đoạn văn bản trong chuỗi nội suy không được xuống dòng nếu không escape.', line, col);
    if (ch === '\\') {
      const next = source[pos + 1];
      if (next === '`' || next === '{' || next === '\\') {
        literal += next;
        pos += 2;
        continue;
      }
      if (next === '\n') { literal += '\n'; pos += 2; continue; }
      if (next === '\r') {
        literal += '\n';
        pos += source[pos + 2] === '\n' ? 3 : 2;
        continue;
      }
      if (next === 'z') {
        pos += 2;
        while (pos < source.length && /\s/.test(source[pos])) pos++;
        continue;
      }
      if (next === 'x') {
        const hex = source.slice(pos + 2, pos + 4);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new LuaToolError('Escape \\x không hợp lệ trong chuỗi nội suy.', line, col);
        literal += String.fromCharCode(parseInt(hex, 16));
        pos += 4;
        continue;
      }
      if (next === 'u' && source[pos + 2] === '{') {
        const close = source.indexOf('}', pos + 3);
        if (close < 0) throw new LuaToolError('Escape \\u{} chưa đóng trong chuỗi nội suy.', line, col);
        const hex = source.slice(pos + 3, close);
        const cp = parseInt(hex, 16);
        if (!/^[0-9a-fA-F]+$/.test(hex) || !Number.isFinite(cp) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
          throw new LuaToolError('Mã Unicode không hợp lệ trong chuỗi nội suy.', line, col);
        }
        literal += unicodeTextToLuaByteString(String.fromCodePoint(cp));
        pos = close + 1;
        continue;
      }
      if (/[0-9]/.test(next || '')) {
        const match = source.slice(pos + 1).match(/^\d{1,3}/);
        const value = Number(match[0]);
        if (value > 255) throw new LuaToolError('Escape thập phân > 255 trong chuỗi nội suy.', line, col);
        literal += String.fromCharCode(value);
        pos += 1 + match[0].length;
        continue;
      }
      const simple = { a:'\x07', b:'\b', f:'\f', n:'\n', r:'\r', t:'\t', v:'\x0b' };
      if (Object.prototype.hasOwnProperty.call(simple, next)) {
        literal += simple[next];
        pos += 2;
        continue;
      }
      throw new LuaToolError('Escape không hợp lệ trong chuỗi nội suy.', line, col);
    }
    if (ch === '{') {
      if (source[pos + 1] === '{') throw new LuaToolError('Luau interpolation không hỗ trợ "{{"; hãy escape dấu ngoặc nhọn.', line, col);
      flush();
      const close = findInterpolationExpressionEnd(source, pos);
      if (close < 0) throw new LuaToolError('Biểu thức trong chuỗi nội suy chưa đóng.', line, col);
      const expression = source.slice(pos + 1, close).trim();
      if (!expression) throw new LuaToolError('Biểu thức nội suy không được để trống.', line, col);
      parts.push({ kind: 'expression', value: expression });
      pos = close + 1;
      continue;
    }
    literal += ch;
    pos++;
  }
  throw new LuaToolError('Chuỗi nội suy chưa đóng dấu backtick.', line, col);
}

export function tokenizeLua(source, options = {}) {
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
    if (ch === '`') {
      const parsed = readLuauInterpolatedString(source, pos, sl, sc);
      consume(parsed.end - pos);
      tokens.push({ type: 'INTERPOLATED', value: parsed.parts, raw: source.slice(sp, pos), line: sl, col: sc });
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
  const requestedLanguage = normalizeLuaLanguage(options && options.language);
  const inferredDialect = detectLuaDialect(tokens);
  if (requestedLanguage === 'lua51' && inferredDialect !== 'lua51') {
    raiseTokenError(tokens.find(t => t.type !== 'WS' && t.type !== 'COMMENT' && t.type !== 'EOF') || tokens[0],
      inferredDialect === 'luau'
        ? 'Đã phát hiện cú pháp Luau. Hãy dùng chế độ auto hoặc Luau.'
        : 'Đã phát hiện cú pháp yêu cầu dialect mới hơn Lua 5.1. Hãy dùng chế độ auto hoặc chọn đúng phiên bản Lua.');
  }
  const dialect = requestedLanguage === 'auto' ? inferredDialect : requestedLanguage;
  const significant = tokens.filter(t => t.type !== 'WS' && t.type !== 'COMMENT' && t.type !== 'EOF');
  const hasGoto = significant.some((t, i) =>
    (t.value === 'goto' && significant[i + 1]?.type === 'IDENTIFIER') ||
    (t.value === '::' && significant[i + 1]?.type === 'IDENTIFIER' && significant[i + 2]?.value === '::')
  );
  const hasClose = significant.some((t, i) => t.value === '<' && significant[i + 1]?.value === 'close' && significant[i + 2]?.value === '>');
  const hasGlobal = significant.some((t, i) => t.value === 'global' &&
    (significant[i + 1]?.type === 'IDENTIFIER' || ['<','*'].includes(significant[i + 1]?.value))
  );
  if (hasGoto && ['lua52','lua53','lua54','lua55','luajit'].includes(dialect)) {
    raiseTokenError(significant.find(t => t.value === 'goto' || t.value === '::'),
      'Cú pháp goto/label đã được nhận diện, nhưng VM hiện chưa mô phỏng nhảy nhãn an toàn. Hãy thay bằng cấu trúc vòng lặp tương đương.');
  }
  if (hasClose) {
    raiseTokenError(significant.find(t => t.value === 'close'),
      'Lua 5.4 <close> cần gọi __close khi thoát scope; VM chưa hỗ trợ đầy đủ semantics này nên source bị từ chối để tránh đổi hành vi.');
  }
  if (hasGlobal) {
    raiseTokenError(significant.find(t => t.value === 'global'),
      'Lua 5.5 explicit global declarations chưa được VM hỗ trợ đầy đủ. Source được từ chối để tránh thay đổi semantics.');
  }
  if (dialect === 'luau') {
    for (const token of tokens) {
      if (token.type === 'IDENTIFIER' && token.value === 'continue') token.type = 'KEYWORD';
    }
  }
  Object.defineProperty(tokens, 'dialect', { value: dialect, enumerable: false });
  return tokens;
}

// ============================================================
// PARSER
// ============================================================
export const BINARY_PRECEDENCE = new Map([
  ['or',1],['and',2],['<',3],['>',3],['<=',3],['>=',3],['~=',3],['==',3],
  ['|',4],['~',5],['&',6],['<<',7],['>>',7],['..',8],['+',9],['-',9],
  ['*',10],['/',10],['//',10],['%',10],['^',12]
]);

export class LuaParser {
  constructor(tokens) {
    this.tokens = tokens.filter(t => t.type !== 'WS' && t.type !== 'COMMENT');
    this.dialect = tokens.dialect || 'lua51';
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
  parseFunctionAttributes() {
    const attributes = [];
    while (this.match('@')) {
      if (this.match('[')) {
        if (this.check(']')) raiseTokenError(this.current(), 'Danh sách thuộc tính Luau không được để trống.');
        while (!this.check(']') && this.current().type !== 'EOF') {
          const attribute = this.expectIdentifier();
          if (!['native', 'deprecated'].includes(attribute.value)) {
            raiseTokenError(attribute, 'Thuộc tính Luau chưa được hỗ trợ: @' + attribute.value);
          }
          attributes.push(attribute.value);
          if (this.check('(')) this.skipBalanced('(', ')');
          else if (this.current().type === 'STRING') this.advance();
          else if (this.check('{')) this.skipBalanced('{', '}');
          if (!this.match(',')) break;
        }
        this.expect(']');
      } else {
        const attribute = this.expectIdentifier();
        if (!['native', 'deprecated'].includes(attribute.value)) {
          raiseTokenError(attribute, 'Thuộc tính Luau chưa được hỗ trợ: @' + attribute.value);
        }
        attributes.push(attribute.value);
        if (this.check('(')) this.skipBalanced('(', ')');
      }
    }
    return attributes;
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
    if (this.check('@')) {
      this.parseFunctionAttributes();
      const nextIsFunction = this.check('function');
      const nextIsLocalFunction = this.check('local') && this.peek().value === 'function';
      if (!nextIsFunction && !nextIsLocalFunction) {
        raiseTokenError(this.current(), 'Thuộc tính Luau chỉ có thể đứng trước khai báo hàm.');
      }
      return this.parseStatement();
    }
    if (this.check('const') && this.dialect === 'luau') {
      this.advance();
      if (this.match('function')) {
        const name = this.expectIdentifier();
        this.skipGenericsIfAny();
        const functionNode = this.parseFunctionBody(false);
        return { type: 'LocalFunction', name: name.value, functionNode, isConst: true, token };
      }
      const names = [];
      const readName = () => {
        const name = this.expectIdentifier();
        names.push(name.value);
        if (this.match(':')) this.skipType();
      };
      readName();
      while (this.match(',')) readName();
      if (!this.match('=')) raiseTokenError(this.current(), 'Luau const declarations require an initializer.');
      const values = this.parseExpressionList();
      return { type: 'Local', names, attributes: names.map(() => 'const'), values, token };
    }
    if (this.match('local')) {
      if (this.match('function')) {
        const n = this.expectIdentifier();
        this.skipGenericsIfAny();
        const f = this.parseFunctionBody(false);
        return { type: 'LocalFunction', name: n.value, functionNode: f, token };
      }
      const readAttribute = () => {
        if (!this.match('<')) return null;
        const attribute = this.expectIdentifier();
        this.expect('>');
        if (attribute.value === 'close') raiseTokenError(attribute, 'Lua 5.4 <close> cần unwinding __close khi thoát scope; VM chưa hỗ trợ đầy đủ nên source bị từ chối.');
        if (attribute.value !== 'const') raiseTokenError(attribute, 'Thuộc tính local chưa được hỗ trợ: <' + attribute.value + '>.');
        if (!['lua54','lua55'].includes(this.dialect)) raiseTokenError(attribute, '<const> yêu cầu Lua 5.4 hoặc Lua 5.5.');
        return 'const';
      };
      const names = [], attributes = [];
      const readName = () => {
        const name = this.expectIdentifier();
        names.push(name.value);
        attributes.push(readAttribute());
        if (this.match(':')) this.skipType();
      };
      readName();
      while (this.match(',')) readName();
      const values = this.match('=') ? this.parseExpressionList() : [];
      return { type: 'Local', names, attributes, values, token };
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
    if (this.check('type') && this.current().type === 'IDENTIFIER' && this.peek().value === 'function') {
      this.advance();
      this.advance();
      this.expectIdentifier();
      this.skipGenericsIfAny();
      this.parseFunctionBody(false);
      return { type: 'Nop', token };
    }
    if (this.check('export') && this.peek().value === 'type' && this.tokens[this.index + 2]?.value === 'function') {
      this.advance();
      this.advance();
      this.advance();
      this.expectIdentifier();
      this.skipGenericsIfAny();
      this.parseFunctionBody(false);
      return { type: 'Nop', token };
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
    let namedVararg = null;
    if (!this.check(')')) {
      while (true) {
        if (this.check('...')) {
          this.advance();
          isVararg = true;
          if (this.current().type === 'IDENTIFIER') {
            if (this.dialect !== 'lua55') {
              raiseTokenError(this.current(), 'Named variadic arguments (...) require Lua 5.5.');
            }
            namedVararg = this.advance().value;
          }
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
    return { type: 'Function', parameters: params, isVararg, namedVararg, body };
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
    else if (token.type === 'INTERPOLATED') {
      this.advance();
      const parts = token.value.map(part => {
        if (part.kind === 'text') return { type: 'String', value: part.value, token };
        const nestedTokens = tokenizeLua(part.value, { language: 'luau' });
        const nestedParser = new LuaParser(nestedTokens);
        const expression = nestedParser.parseExpression();
        if (nestedParser.current().type !== 'EOF') raiseTokenError(nestedParser.current(), 'Biểu thức nội suy có phần dư không hợp lệ.');
        return expression;
      });
      result = { type: 'InterpolatedString', parts, token };
    }
    else if (this.check('@')) {
      this.parseFunctionAttributes();
      this.expect('function');
      this.skipGenericsIfAny();
      result = this.parseFunctionBody(false);
    }
    else if (this.match('function')) {
      this.skipGenericsIfAny();
      result = this.parseFunctionBody(false);
    }
    else if (this.check('{')) result = this.parseTableConstructor();
    else if (this.check('...')) { this.advance(); result = { type: 'Vararg', token }; }
    else result = this.parsePrefixExpression();
    // Cast '::' bó chặt vào biểu thức đơn, dùng skipTypeUnion (bản skipType đầy
    // đủ sẽ nuốt cả phần còn lại của file vì không dừng ở identifier)
    while (this.dialect === 'luau' && this.check('::')) {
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
export function isUnsafeIntegerLiteral(node) {
  if (!node || node.type !== 'Number' || Number.isSafeInteger(node.value) || !Number.isInteger(node.value)) {
    return false;
  }
  return typeof node.raw === 'string' && node.raw.length > 0;
}

export function compareLuaByteStrings(left, right) {
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const a = left.charCodeAt(i);
    const b = right.charCodeAt(i);
    if (a !== b) return a < b ? -1 : 1;
  }
  return left.length === right.length ? 0 : (left.length < right.length ? -1 : 1);
}

export function isLuaFloatLiteral(node) {
  if (!node || node.type !== 'Number' || typeof node.raw !== 'string') return false;
  if (/^0[xX]/.test(node.raw)) return /[.pP]/.test(node.raw);
  return /[.eE]/.test(node.raw) || node.raw.includes('.');
}

export function formatFoldedLuaNumber(value, asFloat) {
  if (Object.is(value, -0)) return asFloat ? '-0.0' : '-0';
  const text = String(value);
  return asFloat && Number.isInteger(value) && !/[eE]/.test(text) ? text + '.0' : text;
}

export function foldConstant(node) {
  if (!node || typeof node !== 'object') return node;
  if (node.type === 'Unary') {
    const v = foldConstant(node.value);
    if (isUnsafeIntegerLiteral(v)) return { ...node, value: v };
    if (['Number','Boolean','Nil','String'].includes(v.type)) {
      const val = v.type === 'Nil' ? null : v.value;
      if (node.operator === '-' && typeof val === 'number') {
        const asFloat = isLuaFloatLiteral(v);
        return { type: 'Number', value: -val, raw: formatFoldedLuaNumber(-val, asFloat), token: node.token };
      }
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
  if (!lits.includes(l.type) || !lits.includes(r.type) ||
      isUnsafeIntegerLiteral(l) || isUnsafeIntegerLiteral(r)) {
    return { ...node, left: l, right: r };
  }
  const lv = l.type === 'Nil' ? null : l.value;
  const rv = r.type === 'Nil' ? null : r.value;
  let res;
  let resultIsFloat = false;
  const numericOperands = typeof lv === 'number' && typeof rv === 'number';
  const floatOperand = isLuaFloatLiteral(l) || isLuaFloatLiteral(r);
  try {
    switch (node.operator) {
      case '+': if (numericOperands) { res = lv + rv; resultIsFloat = floatOperand; } break;
      case '-': if (numericOperands) { res = lv - rv; resultIsFloat = floatOperand; } break;
      case '*': if (numericOperands) { res = lv * rv; resultIsFloat = floatOperand; } break;
      case '/': if (numericOperands && rv !== 0) { res = lv / rv; resultIsFloat = true; } break;
      case '//': if (numericOperands && rv !== 0) { res = Math.floor(lv / rv); resultIsFloat = floatOperand; } break;
      case '%': if (numericOperands && rv !== 0) { res = lv - Math.floor(lv / rv) * rv; resultIsFloat = floatOperand; } break;
      case '^': if (numericOperands) { res = Math.pow(lv, rv); resultIsFloat = true; } break;
      case '..': if (typeof lv === 'string' && typeof rv === 'string') res = lv + rv; break;
      case '==': res = lv === rv; break;
      case '~=': res = lv !== rv; break;
      case '<': if (typeof lv === 'number' && typeof rv === 'number') res = lv < rv; else if (typeof lv === 'string' && typeof rv === 'string') res = compareLuaByteStrings(lv, rv) < 0; break;
      case '<=': if (typeof lv === 'number' && typeof rv === 'number') res = lv <= rv; else if (typeof lv === 'string' && typeof rv === 'string') res = compareLuaByteStrings(lv, rv) <= 0; break;
      case '>': if (typeof lv === 'number' && typeof rv === 'number') res = lv > rv; else if (typeof lv === 'string' && typeof rv === 'string') res = compareLuaByteStrings(lv, rv) > 0; break;
      case '>=': if (typeof lv === 'number' && typeof rv === 'number') res = lv >= rv; else if (typeof lv === 'string' && typeof rv === 'string') res = compareLuaByteStrings(lv, rv) >= 0; break;
    }
  } catch (e) { return { ...node, left: l, right: r }; }
  if (res === undefined || (typeof res === 'number' && !Number.isFinite(res)) ||
      (typeof res === 'number' && Number.isInteger(res) && !Number.isSafeInteger(res))) {
    return { ...node, left: l, right: r };
  }
  if (res === null) return { type: 'Nil', token: node.token };
  if (typeof res === 'boolean') return { type: 'Boolean', value: res, token: node.token };
  if (typeof res === 'number') return {
    type: 'Number',
    value: res,
    raw: formatFoldedLuaNumber(res, resultIsFloat),
    token: node.token
  };
  if (typeof res === 'string') return { type: 'String', value: res, token: node.token };
  return { ...node, left: l, right: r };
}

// ============================================================
// COMPILER (AST → Bytecode SoA)
// ============================================================
