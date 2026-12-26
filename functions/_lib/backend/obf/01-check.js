import { randomFillSync } from 'node:crypto';
// obfuscator.js
// Thodev 1.1.2 - Node.js runtime adapted from the stable web core

// ============================================================
// UTILS
// ============================================================
const RANDOM_WORD_POOL = new Uint32Array(4096);
let randomWordCursor = RANDOM_WORD_POOL.length;

function nextSecureRandomWord() {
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

function randomInteger(min, max) {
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

function xorByte(a, b) {
  return (a ^ b) & 255;
}

function xorInt(a, b) {
  const low = ((a % 4294967296) ^ (b % 4294967296)) >>> 0;
  const high = (Math.floor(a / 4294967296) ^ Math.floor(b / 4294967296)) >>> 0;
  return high * 4294967296 + low;
}

function createMaskedWordSchedule(words) {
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
  constructor(msg, line, col, tokenType = null, tokenValue = null) {
    super(msg);
    this.name = 'LuaToolError';
    this.line = line || 1;
    this.column = col || 1;
    this.tokenType = tokenType;
    this.tokenValue = tokenValue;
  }
}

function raiseTokenError(tok, msg) {
  throw new LuaToolError(msg, tok.line, tok.col, tok.type || null, tok.raw ?? tok.value ?? null);
}

// ============================================================
// LEXER
// ============================================================
const LUA_KEYWORDS = new Set([
  'and','break','do','else','elseif','end','false','for','function',
  'if','in','local','nil','not','or','repeat','return','then','true','until','while'
]);

const LUA_OPERATORS = [
  '...','//=','..=','+=','-=','*=','/=','%=','^=','//','..','==','~=','<=','>=',
  '<<','>>','::','->','+','-','*','/','%','^','#','<','>','=','(',')','{','}',
  '[',']',';',':',',','.','&','|','~','?','!','@','@'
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

function normalizeLuaLanguage(value) {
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

function detectLuauSyntax(tokens) {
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

function detectLuaDialect(tokens) {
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

function skipLuaQuotedRegion(source, pos, quote) {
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

function skipLuaLongRegion(source, pos) {
  const open = source.slice(pos).match(/^\[(=*)\[/);
  if (!open) return -1;
  const close = ']' + open[1] + ']';
  const end = source.indexOf(close, pos + open[0].length);
  return end < 0 ? -1 : end + close.length;
}

function skipLuauBacktickRegion(source, pos) {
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

function findInterpolationExpressionEnd(source, start) {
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
