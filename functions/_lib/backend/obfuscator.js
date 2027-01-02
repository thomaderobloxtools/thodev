// obfuscator.js
// Toobf 2.0.5 - Node.js runtime adapted from the stable web core
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import { createHmac, randomFillSync } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { chacha20Xor } from './payload-cipher.js';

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

function readLuauInterpolatedString(source, start, line, col) {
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

function tokenizeLua(source, options = {}) {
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
const BINARY_PRECEDENCE = new Map([
  ['or',1],['and',2],['<',3],['>',3],['<=',3],['>=',3],['~=',3],['==',3],
  ['|',4],['~',5],['&',6],['<<',7],['>>',7],['..',8],['+',9],['-',9],
  ['*',10],['/',10],['//',10],['%',10],['^',12]
]);

class LuaParser {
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
function isUnsafeIntegerLiteral(node) {
  if (!node || node.type !== 'Number' || Number.isSafeInteger(node.value) || !Number.isInteger(node.value)) {
    return false;
  }
  return typeof node.raw === 'string' && node.raw.length > 0;
}

function compareLuaByteStrings(left, right) {
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const a = left.charCodeAt(i);
    const b = right.charCodeAt(i);
    if (a !== b) return a < b ? -1 : 1;
  }
  return left.length === right.length ? 0 : (left.length < right.length ? -1 : 1);
}

function isLuaFloatLiteral(node) {
  if (!node || node.type !== 'Number' || typeof node.raw !== 'string') return false;
  if (/^0[xX]/.test(node.raw)) return /[.pP]/.test(node.raw);
  return /[.eE]/.test(node.raw) || node.raw.includes('.');
}

function formatFoldedLuaNumber(value, asFloat) {
  if (Object.is(value, -0)) return asFloat ? '-0.0' : '-0';
  const text = String(value);
  return asFloat && Number.isInteger(value) && !/[eE]/.test(text) ? text + '.0' : text;
}

function foldConstant(node) {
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
const VM_OPCODE_NAMES = [
  'LOADK','MOVE','LOADNIL','LOADBOOL','ADD','SUB','MUL','DIV','IDIV','MOD','POW','UNM',
  'CONCAT','LEN','NOT','EQ','NEQ','LT','LE','GT','GE','JMP','TEST','TESTSET','CALL','CALLVAR',
  'RETURN','RETURNVAR','RETURNMULTI','GETGLOBAL','SETGLOBAL','GETTABLE','SETTABLE','NEWTABLE','SELF','CLOSURE',
  'VARARG','VARARGTABLE','FORPREP','FORLOOP','TFORLOOP','TFORPREP','NOP','HALT','GETUPVAL',
  'SETUPVAL','JMPIF','JMPIFNOT','BAND','BOR','BXOR','SHL','SHR','BNOT','SETLIST',
  'GHOST_MIX','GHOST_FOLD','GHOST_ROUTE','TOSTRING','GENFORPREP','NEWBOX',
  'MUT_ADD',
  'MUT_SUB',
  'MUT_MUL',
  'MUT_DIV',
  'MUT_IDIV',
  'MUT_MOD',
  'MUT_POW',
  'MUT_CONCAT',
  'MUT_EQ',
  'MUT_NEQ',
  'MUT_LT',
  'MUT_LE',
  'MUT_GT',
  'MUT_GE',
  'MUT_BAND',
  'MUT_BOR',
  'MUT_BXOR',
  'MUT_SHL',
  'MUT_SHR',
  'MUT_UNM',
  'MUT_LEN',
  'MUT_NOT',
  'MUT_BNOT',
  'MUT_GETTABLE',
  'MUT_SETTABLE',
  'MUT_MOVE',
  'MUT_LOADK',
  'STACK_ADD',
  'STACK_SUB',
  'STACK_MUL',
  'STACK_DIV',
  'STACK_IDIV',
  'STACK_MOD',
  'STACK_POW',
  'STACK_CONCAT',
  'STACK_EQ',
  'STACK_NEQ',
  'STACK_LT',
  'STACK_LE',
  'STACK_GT',
  'STACK_GE',
  'STACK_BAND',
  'STACK_BOR',
  'STACK_BXOR',
  'STACK_SHL',
  'STACK_SHR',
  'STACK_UNM',
  'STACK_LEN',
  'STACK_NOT',
  'STACK_BNOT',
  'STACK_GETTABLE',
  'STACK_SETTABLE',
  'SUPER_MOVE',
  'SUPER_UNARY_MOVE'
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
  GETUPVAL:['a'], SETUPVAL:['a'], SETLIST:['a','c'], TOSTRING:['a','b'], GENFORPREP:['a'], NEWBOX:['a'],
  GHOST_MIX:['a','b','c'], GHOST_FOLD:['a','b','c'], GHOST_ROUTE:['a','b'],
  MUT_ADD:['a','b','c'], MUT_SUB:['a','b','c'], MUT_MUL:['a','b','c'], MUT_DIV:['a','b','c'], MUT_IDIV:['a','b','c'], MUT_MOD:['a','b','c'], MUT_POW:['a','b','c'], MUT_CONCAT:['a','b','c'],
  MUT_EQ:['a','b','c'], MUT_NEQ:['a','b','c'], MUT_LT:['a','b','c'], MUT_LE:['a','b','c'], MUT_GT:['a','b','c'], MUT_GE:['a','b','c'], MUT_BAND:['a','b','c'], MUT_BOR:['a','b','c'], MUT_BXOR:['a','b','c'], MUT_SHL:['a','b','c'], MUT_SHR:['a','b','c'],
  MUT_UNM:['a','b'], MUT_LEN:['a','b'], MUT_NOT:['a','b'], MUT_BNOT:['a','b'], MUT_GETTABLE:['a','b','c'], MUT_SETTABLE:['a','b','c'], MUT_MOVE:['a','b'], MUT_LOADK:['a'],
  STACK_ADD:['a','b','c'], STACK_SUB:['a','b','c'], STACK_MUL:['a','b','c'], STACK_DIV:['a','b','c'], STACK_IDIV:['a','b','c'], STACK_MOD:['a','b','c'], STACK_POW:['a','b','c'], STACK_CONCAT:['a','b','c'],
  STACK_EQ:['a','b','c'], STACK_NEQ:['a','b','c'], STACK_LT:['a','b','c'], STACK_LE:['a','b','c'], STACK_GT:['a','b','c'], STACK_GE:['a','b','c'], STACK_BAND:['a','b','c'], STACK_BOR:['a','b','c'], STACK_BXOR:['a','b','c'], STACK_SHL:['a','b','c'], STACK_SHR:['a','b','c'],
  STACK_UNM:['a','b'], STACK_LEN:['a','b'], STACK_NOT:['a','b'], STACK_BNOT:['a','b'], STACK_GETTABLE:['a','b','c'], STACK_SETTABLE:['a','b','c'], SUPER_MOVE:['a','b','c'], SUPER_UNARY_MOVE:['a','b']
};


const VM_OPCODE_SET = new Set(VM_OPCODE_NAMES);

function vmInvariantFailure() {
  throw new LuaToolError('The compiled VM graph failed structural validation.', 1, 1);
}

const INSTRUCTION_GUARD_MODULUS = 2147483647;

export function calculateInstructionGuard(opcode, operands, position, guardSeed, flowGuardTable, mixMod = 65521) {
  if (!Number.isSafeInteger(opcode) || opcode < 0 || opcode > 255 ||
      !Array.isArray(operands) || operands.length !== 4 ||
      operands.some(value => !Number.isSafeInteger(value) || value < 0) ||
      !Number.isSafeInteger(position) || position < 1 ||
      !Number.isSafeInteger(guardSeed) || guardSeed < 1 || guardSeed >= INSTRUCTION_GUARD_MODULUS ||
      !Number.isSafeInteger(mixMod) || mixMod < 50021 || mixMod > 65521 ||
      !Array.isArray(flowGuardTable) || flowGuardTable.length !== 9 ||
      flowGuardTable.some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new TypeError('Invalid instruction guard input.');
  }
  const mod = INSTRUCTION_GUARD_MODULUS;
  let hash = (guardSeed +
    flowGuardTable[0] * 17 + flowGuardTable[1] * 31 +
    flowGuardTable[2] * 47 + flowGuardTable[3] * 61 +
    flowGuardTable[4] * 73 + flowGuardTable[5] * 89 +
    flowGuardTable[6] * 101 + flowGuardTable[7] * 113 +
    flowGuardTable[8] * 127) % mod;
  const values = [opcode, ...operands, position, ...flowGuardTable];
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    const low = value % mixMod;
    const high = Math.floor(value / mixMod) % mixMod;
    hash = (hash * 257 + low + high * 17 +
      (hash % 251) * (low % 251) + (index + 1) * 29) % mod;
    hash = (hash * 257 + high + (low * high) % mixMod +
      (low * low + high * high) % mixMod + (index + 1) * 113) % mod;
  }
  return Math.floor(hash);
}

export function feistelDispatchByte(value, roundKeys) {
  if (!Number.isInteger(value) || value < 0 || value > 255 ||
      !Array.isArray(roundKeys) || roundKeys.length !== 16 ||
      roundKeys.some(key => !Number.isInteger(key) || key < 0 || key > 15)) {
    throw new TypeError('Invalid dispatch permutation input.');
  }
  let left = Math.floor(value / 16), right = value % 16;
  for (let round = 0; round < 8; round++) {
    const a = roundKeys[round * 2], b = roundKeys[round * 2 + 1];
    const f = (right * right + a * right + b + (round + 1) * 3) % 16;
    const nextLeft = right, nextRight = left ^ f;
    left = nextLeft;
    right = nextRight;
  }
  return left * 16 + right;
}

export function assignOperandLayouts(prototype) {
  const visit = current => {
    if (!current || typeof current !== 'object' || !Array.isArray(current.functions)) vmInvariantFailure();
    const lanes = [1, 2, 3, 4];
    for (let i = lanes.length - 1; i > 0; i--) {
      const j = randomInteger(0, i);
      [lanes[i], lanes[j]] = [lanes[j], lanes[i]];
    }
    current.operandLayout = lanes;
    current.guardSeed = randomInteger(1, INSTRUCTION_GUARD_MODULUS - 1);
    current.opcodeSalt = randomInteger(1, 65535);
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
        !Number.isSafeInteger(current.guardSeed) || current.guardSeed < 1 ||
        current.guardSeed >= INSTRUCTION_GUARD_MODULUS ||
        !Number.isSafeInteger(current.opcodeSalt) || current.opcodeSalt < 1 || current.opcodeSalt > 65535 ||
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
      if (opcode === 'SUPER_MOVE') {
        const packed = current.soa.regD[index];
        const opId = packed % 32;
        const destination = Math.floor(packed / 32);
        if (opId > 18 || destination < 1 || destination > maxRegister || packed > 32000018) vmInvariantFailure();
      }
      if (opcode === 'SUPER_UNARY_MOVE') {
        const packed = current.soa.regD[index];
        const opId = packed % 8;
        const destination = Math.floor(packed / 8);
        if (opId > 3 || destination < 1 || destination > maxRegister || packed > 8000003) vmInvariantFailure();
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

const VM_POLYMORPHIC_BASE = {
  MUT_ADD:'ADD', MUT_SUB:'SUB', MUT_MUL:'MUL', MUT_DIV:'DIV', MUT_IDIV:'IDIV',
  MUT_MOD:'MOD', MUT_POW:'POW', MUT_CONCAT:'CONCAT', MUT_EQ:'EQ', MUT_NEQ:'NEQ',
  MUT_LT:'LT', MUT_LE:'LE', MUT_GT:'GT', MUT_GE:'GE', MUT_BAND:'BAND', MUT_BOR:'BOR',
  MUT_BXOR:'BXOR', MUT_SHL:'SHL', MUT_SHR:'SHR', MUT_UNM:'UNM', MUT_LEN:'LEN',
  MUT_NOT:'NOT', MUT_BNOT:'BNOT', MUT_GETTABLE:'GETTABLE', MUT_SETTABLE:'SETTABLE',
  MUT_MOVE:'MOVE', MUT_LOADK:'LOADK'
};
const VM_STACK_BASE = {
  STACK_ADD:'ADD', STACK_SUB:'SUB', STACK_MUL:'MUL', STACK_DIV:'DIV', STACK_IDIV:'IDIV',
  STACK_MOD:'MOD', STACK_POW:'POW', STACK_CONCAT:'CONCAT', STACK_EQ:'EQ', STACK_NEQ:'NEQ',
  STACK_LT:'LT', STACK_LE:'LE', STACK_GT:'GT', STACK_GE:'GE', STACK_BAND:'BAND',
  STACK_BOR:'BOR', STACK_BXOR:'BXOR', STACK_SHL:'SHL', STACK_SHR:'SHR',
  STACK_UNM:'UNM', STACK_LEN:'LEN', STACK_NOT:'NOT', STACK_BNOT:'BNOT',
  STACK_GETTABLE:'GETTABLE', STACK_SETTABLE:'SETTABLE'
};
const VM_POLYMORPHIC_BY_BASE = Object.fromEntries(Object.entries(VM_POLYMORPHIC_BASE).map(([variant, base]) => [base, variant]));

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
const VM_STACK_BY_BASE = Object.fromEntries(Object.entries(VM_STACK_BASE).map(([variant, base]) => [base, variant]));


const SUPER_BINARY_NAMES = ['ADD','SUB','MUL','DIV','IDIV','MOD','POW','CONCAT','EQ','NEQ','LT','LE','GT','GE','BAND','BOR','BXOR','SHL','SHR'];
const SUPER_BINARY_IDS = Object.fromEntries(SUPER_BINARY_NAMES.map((name,index)=>[name,index]));
const SUPER_UNARY_NAMES = ['UNM', 'LEN', 'NOT', 'BNOT'];
const SUPER_UNARY_IDS = Object.fromEntries(SUPER_UNARY_NAMES.map((name,index)=>[name,index]));
export function fuseSuperoperators(prototype) {
  const visit = p => {
    const soa = p.soa;
    const n = soa.opcodes.length;
    const jumpTargets = new Set();
    for (let i = 0; i < n; i++) {
      const name = soa.opcodes[i];
      const field = name === 'JMP' ? 'regA' :
        name === 'JMPIF' || name === 'JMPIFNOT' ? 'regB' :
        name === 'FORLOOP' ? 'regD' : name === 'TFORLOOP' ? 'regC' : null;
      if (field) {
        const target = soa[field][i];
        if (Number.isInteger(target) && target >= 1 && target <= n + 1) jumpTargets.add(target);
      }
    }

    const out = { opcodes: [], regA: [], regB: [], regC: [], regD: [] };
    const oldToNew = new Array(n + 2);
    for (let i = 0; i < n;) {
      const name = soa.opcodes[i];
      const next = soa.opcodes[i + 1];
      const moveTarget = soa.regA[i + 1];
      const moveSource = soa.regB[i + 1];
      const safeMoveBoundary = i + 1 < n &&
        next === 'MOVE' &&
        moveSource === soa.regA[i] &&
        !jumpTargets.has(i + 2) &&
        !(i > 0 && (soa.opcodes[i - 1] === 'TEST' || soa.opcodes[i - 1] === 'TESTSET')) &&
        Number.isInteger(moveTarget) &&
        moveTarget >= 1 &&
        moveTarget <= p.maxRegister;

      const binaryId = SUPER_BINARY_IDS[name];
      const unaryId = SUPER_UNARY_IDS[name];
      if (safeMoveBoundary && binaryId !== undefined) {
        oldToNew[i + 1] = out.opcodes.length + 1;
        oldToNew[i + 2] = out.opcodes.length + 2;
        out.opcodes.push('SUPER_MOVE');
        out.regA.push(soa.regA[i]);
        out.regB.push(soa.regB[i]);
        out.regC.push(soa.regC[i]);
        out.regD.push(binaryId + moveTarget * 32);
        i += 2;
        continue;
      }
      if (safeMoveBoundary && unaryId !== undefined) {
        oldToNew[i + 1] = out.opcodes.length + 1;
        oldToNew[i + 2] = out.opcodes.length + 2;
        out.opcodes.push('SUPER_UNARY_MOVE');
        out.regA.push(soa.regA[i]);
        out.regB.push(soa.regB[i]);
        out.regC.push(0);
        out.regD.push(unaryId + moveTarget * 8);
        i += 2;
        continue;
      }

      oldToNew[i + 1] = out.opcodes.length + 1;
      out.opcodes.push(name);
      out.regA.push(soa.regA[i]);
      out.regB.push(soa.regB[i]);
      out.regC.push(soa.regC[i]);
      out.regD.push(soa.regD[i]);
      i++;
    }

    oldToNew[n + 1] = out.opcodes.length + 1;
    if (out.opcodes.length !== n) {
      for (let i = 0; i < out.opcodes.length; i++) {
        const name = out.opcodes[i];
        const field = name === 'JMP' ? 'regA' :
          name === 'JMPIF' || name === 'JMPIFNOT' ? 'regB' :
          name === 'FORLOOP' ? 'regD' : name === 'TFORLOOP' ? 'regC' : null;
        if (!field) continue;
        const oldTarget = out[field][i];
        if (!Number.isInteger(oldTarget) || oldTarget < 1 || oldTarget > n + 1) {
          throw new LuaToolError('Superoperator jump target không hợp lệ.', 1, 1);
        }
        out[field][i] = oldToNew[oldTarget];
      }
      p.soa = out;
    }
    for (const child of p.functions || []) visit(child);
  };
  visit(prototype);
  return prototype;
}

class LuaBytecodeCompiler {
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

function flattenControlFlow(prototype, passes = 1, instructionBudget = 16000) {
  let changed = false;
  let remaining = Math.max(0, Math.floor(instructionBudget));
  for (let pass = 0; pass < passes && remaining >= 8; pass++) {
    const walk = p => {
      const instructionCount = p?.soa?.opcodes?.length || 0;
      if (instructionCount >= 8 && instructionCount <= 12000 && instructionCount <= remaining) {
        if (flattenControlFlowPrototype(p, pass + 1)) {
          changed = true;
          remaining -= instructionCount;
        }
      }
      for (const child of p.functions || []) walk(child);
    };
    walk(prototype);
  }
  return changed;
}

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
// ENCRYPTOR CORE v2 — ARX stream cipher + chained diffusion
// Toàn bộ toán học dùng float-anchor (số .0) để mọi build Lua
// (5.1 / 5.3-32bit / 5.3-64bit / Luau / LuaJIT) cho kết quả giống nhau.
// ============================================================

// Hằng số round của cipher ARX tự chế (định nghĩa 1 lần, nhúng dưới dạng DECIMAL
// để tương thích Lua 5.1 vốn không có literal 0x)
const DEFAULT_ARX_CONSTANTS = Object.freeze({
  A1: 2654435769,
  A2: 2246822519,
  B1: 3040145981,
  B2: 2722418392
});
const BUILD_CONTEXT = new AsyncLocalStorage();

function createBuildBootstrapErrorCodes() {
  const alphabet = 'ABCDFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz2356789';
  const makeCode = () => {
    let value = 'r';
    for (let i = 0; i < 9; i++) value += alphabet[randomInteger(0, alphabet.length - 1)];
    return value;
  };
  return { E1: makeCode(), E2: makeCode(), E3: makeCode() };
}

function getBootstrapErrorCodes() {
  return BUILD_CONTEXT.getStore()?.bootstrapErrorCodes || { E1: 'E41', E2: 'E42', E3: 'E43' };
}

function createBuildArxConstants() {
  const values = new Set();
  while (values.size < 4) values.add(randomInteger(1, 0xffffffff));
  const [A1, A2, B1, B2] = values;
  return { A1, A2, B1, B2 };
}

function getArxConstants() {
  return BUILD_CONTEXT.getStore()?.arxConstants || DEFAULT_ARX_CONSTANTS;
}

function u32(x) { return x >>> 0; }
function bx32(a, b) { return (u32(a) ^ u32(b)) >>> 0; }
function add32(a, b) { return (a + b) >>> 0; }
function rotl32(x, n) {
  x = u32(x); n = ((n % 32) + 32) % 32;
  if (n === 0) return x;
  return u32((x << n) | (x >>> (32 - n)));
}

// Nửa vòng ARX (JS) — bản Lua tương ứng nằm trong runtime
function arxHalf(w0, w1, w2, w3, rc1, rc2) {
  w0 = (w0 + w1 + rc1) >>> 0;
  w3 = rotl32(bx32(w3, w0), 16);
  w2 = (w2 + w3 + rc2) >>> 0;
  w1 = rotl32(bx32(w1, w2), 12);
  return [w0, w1, w2, w3];
}

function arxBytesLE(words) {
  const out = [];
  for (const w of words) {
    out.push(w % 256, Math.floor(w / 256) % 256, Math.floor(w / 65536) % 256, Math.floor(w / 16777216) % 256);
  }
  return out;
}

// Keystream 16 byte cho block thứ b
function streamBlock(W0, W1, W2, W3, b) {
  let w0 = W0, w1 = W1, w2 = add32(W2, (b * 65579) % 4294967296), w3 = W3;
  const rc = getArxConstants();
  [w0, w1, w2, w3] = arxHalf(w0, w1, w2, w3, rc.A1, rc.A2);
  [w0, w1, w2, w3] = arxHalf(w0, w1, w2, w3, rc.B1, rc.B2);
  return arxBytesLE([w0, w1, w2, w3]);
}

// Mask diffusion theo vị trí (p1 = vị trí 1-based)
function diffusionMask(keyA, keyB, p1) {
  return (keyA + ((p1 % 65536) * 31) % 256 + (((p1 % 251) * (p1 % 251)) % 251 * keyB) % 251) % 256;
}

// ============================================================
// PAYLOAD ALPHABET / SBOX / LITERALS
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

function luaQuotedStringLiteral(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function luaMaskedByteString(value, runtimeSlots) {
  const bytes = Array.from(value || [], byte => Number(byte) & 255);
  if (!runtimeSlots || !Number.isSafeInteger(runtimeSlots.char) ||
      !Number.isSafeInteger(runtimeSlots.byte) || !Number.isSafeInteger(runtimeSlots.concat)) {
    throw new TypeError('Masked seal byte strings require a valid runtime primitive map.');
  }
  const charAccessor = '__sealRuntimePool[' + encodeOpaqueInteger(runtimeSlots.char) + ']';
  if (!bytes.length) return '__sealDecodeBytes(' + charAccessor + '())';
  const seed = randomInteger(19, 241);
  const step = randomInteger(31, 251);
  const encoded = bytes.map((byte, index) =>
    encodeOpaqueInteger((byte + seed + (index + 1) * step) % 256)
  );
  return '__sealDecodeBytes(' + charAccessor + '(' + encoded.join(',') + '),' +
    encodeOpaqueInteger(seed) + ',' + encodeOpaqueInteger(step) + ')';
}

function encodeOpaqueInteger(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0x7fffffff) {
    throw new RangeError('Opaque runtime integer is outside the supported range.');
  }
  return '0x' + value.toString(16);
}

function luaFragmentedStringExpression(value) {
  const text = String(value);
  const parts = [];
  let offset = 0;
  while (offset < text.length) {
    const remaining = text.length - offset;
    const size = remaining <= 3 ? remaining : randomInteger(1, Math.min(3, remaining - 1));
    parts.push(luaQuotedStringLiteral(text.slice(offset, offset + size)));
    offset += size;
  }
  if (parts.length < 2) throw new Error('A protected type literal must contain multiple fragments.');
  return '(' + parts.join('..') + ')';
}

function luaFragmentedKey(value) {
  const text = String(value);
  const parts = [];
  let offset = 0;
  while (offset < text.length) {
    const remaining = text.length - offset;
    const size = remaining <= 3 ? remaining : Math.min(randomInteger(2, 3), remaining - 2);
    parts.push(text.slice(offset, offset + size));
    offset += size;
  }
  return '[' + parts.map(luaQuotedStringLiteral).join('..') + ']';
}

function luaEncodedBootstrapKey(value) {
  const encoded = encodeRuntimeByteStream(new TextEncoder().encode(String(value)));
  const rc = getArxConstants();
  return `__D(${luaQuotedStringLiteral(encoded.encoded)},${encoded.seeds.join(',')},${encoded.length},${luaQuotedStringLiteral(encoded.alphabet)},${rc.A1},${rc.A2},${rc.B1},${rc.B2})`;
}

function createBootstrapAlphabet() {
  const alphabet = Array.from({ length: 94 }, (_, index) => String.fromCharCode(index + 33));
  for (let i = alphabet.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [alphabet[i], alphabet[j]] = [alphabet[j], alphabet[i]];
  }
  return alphabet.join('');
}

function encodeRuntimeByteStream(bytes) {
  const input = Array.from(bytes || [], byte => Number(byte) & 255);
  const seeds = [
    randomInteger(0, 4294967295),
    randomInteger(0, 4294967295),
    randomInteger(0, 4294967295),
    randomInteger(0, 4294967295)
  ];
  let blockIndex = -1;
  let keystream = null;
  const cipher = input.map((byte, index) => {
    const block = Math.floor(index / 16);
    if (block !== blockIndex) {
      keystream = streamBlock(seeds[0], seeds[1], seeds[2], seeds[3], block);
      blockIndex = block;
    }
    return (byte + keystream[index % 16]) % 256;
  });

  const alphabet = createBootstrapAlphabet();
  let encoded = '';

  for (let offset = 0; offset < cipher.length; offset += 4) {
    const value =
      cipher[offset] * 16777216 +
      (cipher[offset + 1] || 0) * 65536 +
      (cipher[offset + 2] || 0) * 256 +
      (cipher[offset + 3] || 0);
    const digits = new Array(5);
    let remaining = value;

    for (let i = 4; i >= 0; i--) {
      digits[i] = remaining % 94;
      remaining = Math.floor(remaining / 94);
    }

    if (remaining !== 0) throw new Error('Bootstrap encoding failed.');
    for (const digit of digits) encoded += alphabet[digit];
  }

  return { seeds, encoded, length: input.length, alphabet };
}

function encodeBootstrapLiteral(value) {
  const activeBootstrapLiteralPool = BUILD_CONTEXT.getStore()?.bootstrapLiteralPool;
  if (activeBootstrapLiteralPool) {
    const isText = typeof value === 'string';
    const bytes = isText
      ? Array.from(new TextEncoder().encode(value))
      : Array.from(value || [], byte => Number(byte) & 255);
    const key = isText ? 's:' + value : 'b:' + bytes.join(',');
    let id = activeBootstrapLiteralPool.ids.get(key);
    if (!id) {
      id = activeBootstrapLiteralPool.values.length + 1;
      activeBootstrapLiteralPool.ids.set(key, id);
      activeBootstrapLiteralPool.values.push({ bytes });
    }
    return `__SREF(${id})`;
  }

  const bytes = typeof value === 'string'
    ? Array.from(new TextEncoder().encode(value))
    : Array.from(value || [], byte => Number(byte) & 255);
  const encoded = encodeRuntimeByteStream(bytes);
  const fragments = [];

  for (let offset = 0; offset < encoded.encoded.length;) {
    const remaining = encoded.encoded.length - offset;
    const size = remaining <= 56 ? remaining : randomInteger(24, 40);
    fragments.push(luaQuotedStringLiteral(encoded.encoded.slice(offset, offset + size)));
    offset += size;
  }

  const expression = fragments.length > 1
    ? '__TAB.concat({' + fragments.join(',') + '})'
    : (fragments[0] || "''");

  const rc = getArxConstants();
  return `__BDEC(${expression},${encoded.seeds.join(',')},${encoded.length},${luaQuotedStringLiteral(encoded.alphabet)},${rc.A1},${rc.A2},${rc.B1},${rc.B2})`;
}

function encodeBootstrapLiteralPool(pool) {
  const bytes = [];

  for (const entry of pool.values) {
    const data = entry.bytes;
    const length = data.length;
    bytes.push(
      length % 256,
      Math.floor(length / 256) % 256,
      Math.floor(length / 65536) % 256,
      Math.floor(length / 16777216) % 256
    );
    for (const byte of data) bytes.push(byte);
  }

  const encoded = encodeRuntimeByteStream(bytes);
  const fragments = [];

  for (let offset = 0; offset < encoded.encoded.length;) {
    const remaining = encoded.encoded.length - offset;
    const size = remaining <= 72 ? remaining : randomInteger(32, 48);
    fragments.push(luaQuotedStringLiteral(encoded.encoded.slice(offset, offset + size)));
    offset += size;
  }

  const expression = fragments.length > 1
    ? '__TAB.concat({' + fragments.join(',') + '})'
    : (fragments[0] || "''");

  const rc = getArxConstants();
  return `local __PL=__BDEC(${expression},${encoded.seeds.join(',')},${encoded.length},${luaQuotedStringLiteral(encoded.alphabet)},${rc.A1},${rc.A2},${rc.B1},${rc.B2});local __SL={};local __PP=1;for __PI=1,${pool.values.length} do local __PN=__byte(__PL,__PP)+__byte(__PL,__PP+1)*256+__byte(__PL,__PP+2)*65536+__byte(__PL,__PP+3)*16777216;__PP=__PP+4;__SL[__PI]=__sub(__PL,__PP,__PP+__PN-1);__PP=__PP+__PN end;local __SREF=function(i)return __SL[i] end;__PL=nil;__PP=nil`;
}

function luaByteStringLiteral(value) {
  return encodeBootstrapLiteral(value);
}

function luaEncodedIdentifierLiteral(value) {
  return encodeBootstrapLiteral(String(value));
}

// Mã hoá payload: raw -> diffusion -> ARX stream -> sbox -> base94 packing

function fillRandomWords(words) {
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    for (let offset = 0; offset < words.length; offset += 16384) {
      globalThis.crypto.getRandomValues(words.subarray(offset, Math.min(words.length, offset + 16384)));
    }
  } else {
    for (let offset = 0; offset < words.length; offset += 16384) {
      randomFillSync(words.subarray(offset, Math.min(words.length, offset + 16384)));
    }
  }
}
function getNativeEncoderPath() {
  const configuredPath = process.env.TDEV_VM_NATIVE_PATH?.trim();
  if (configuredPath) return configuredPath;
  const binaryName = process.platform === 'win32' ? 'tdev-payload-encoder.exe' : 'tdev-payload-encoder';
  return fileURLToPath(new URL('./build/' + binaryName, import.meta.url));
}

function nativeRuntimeAvailable() {
  if (typeof process === 'undefined' || process.release?.name !== 'node' || typeof nodeSpawn !== 'function') return false;
  try {
    return existsSync(getNativeEncoderPath());
  } catch {
    return false;
  }
}
function makeNativePayloadPacket(bytes, pads, keys) {
  const alphabet = new TextEncoder().encode(keys.alphabet);
  const sbox = Uint8Array.from(keys.payloadSBox);
  const stream = keys.stream;
  const rc = getArxConstants();
  const config = [stream.W0, stream.W1, stream.W2, stream.W3, stream.dseed, stream.keyA, stream.keyB, rc.A1, rc.A2, rc.B1, rc.B2];
  const packet = new Uint8Array(12 + bytes.length + pads.length * 4 + alphabet.length + sbox.length + config.length * 4);
  packet.set([84, 68, 86, 50], 0);
  const view = new DataView(packet.buffer);
  view.setUint32(4, bytes.length, true);
  view.setUint32(8, alphabet.length, true);
  let offset = 12;
  packet.set(bytes, offset);
  offset += bytes.length;
  packet.set(new Uint8Array(pads.buffer, pads.byteOffset, pads.byteLength), offset);
  offset += pads.byteLength;
  packet.set(alphabet, offset);
  offset += alphabet.length;
  packet.set(sbox, offset);
  offset += sbox.length;
  for (let i = 0; i < config.length; i++) view.setUint32(offset + i * 4, config[i], true);
  return packet;
}
const NATIVE_ENCODER_TIMEOUT_MS = 45000;
async function encodePayloadAlphabetNative(bytes, keys) {
  if (!nativeRuntimeAvailable()) return null;
  const pads = new Uint32Array(bytes.length);
  fillRandomWords(pads);
  const packet = makeNativePayloadPacket(bytes, pads, keys);
  const expectedLength = bytes.length * 2;
  return await new Promise(resolve => {
    let child, settled = false, total = 0, timeout = null;
    const chunks = [];
    const finish = value => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      resolve(value);
    };
    const stopChild = () => {
      try {
        if (child && !child.killed) child.kill();
      } catch {}
    };
    try {
      child = nodeSpawn(getNativeEncoderPath(), [], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
        env: {
          PATH: process.env.PATH || '',
          LANG: 'C',
          LC_ALL: 'C'
        }
      });
    } catch {
      finish(null);
      return;
    }
    timeout = setTimeout(() => {
      stopChild();
      finish(null);
    }, NATIVE_ENCODER_TIMEOUT_MS);
    timeout.unref?.();
    child.stdout.on('data', chunk => {
      const data = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
      total += data.length;
      if (total > expectedLength) {
        stopChild();
        finish(null);
        return;
      }
      chunks.push(data);
    });
    child.stdout.once('error', () => {
      stopChild();
      finish(null);
    });
    child.once('error', () => finish(null));
    child.once('close', code => {
      if (code !== 0 || total !== expectedLength) {
        finish(null);
        return;
      }
      const result = new Uint8Array(total);
      let position = 0;
      for (const chunk of chunks) {
        result.set(chunk, position);
        position += chunk.length;
      }
      const decoded = new TextDecoder('ascii').decode(result);
      for (let i = 0; i < decoded.length; i++) {
        if (keys.alphabet.indexOf(decoded[i]) < 0) {
          finish(null);
          return;
        }
      }
      finish(decoded);
    });
    child.stdin.once('error', () => {
      stopChild();
      finish(null);
    });
    try {
      child.stdin.end(packet);
    } catch {
      stopChild();
      finish(null);
    }
  });
}
let acceleratorInstancePromise = null;
async function getAcceleratorInstance() {
  if (!acceleratorInstancePromise) {
    acceleratorInstancePromise = readFile(new URL('./accelerator.wasm', import.meta.url))
      .then(bytes => WebAssembly.instantiate(bytes))
      .then(result => result.instance)
      .catch(() => null);
  }
  return acceleratorInstancePromise;
}
async function encodePayloadAlphabetWasm(bytes, keys) {
  const instance = await getAcceleratorInstance();
  if (!instance || !instance.exports || !instance.exports.memory ||
      typeof instance.exports.tdev_alloc !== 'function' ||
      typeof instance.exports.tdev_reset !== 'function' ||
      typeof instance.exports.tdev_encode !== 'function') return null;
  const ex = instance.exports;
  const alphabet = new TextEncoder().encode(keys.alphabet);
  const sbox = Uint8Array.from(keys.payloadSBox);
  const stream = keys.stream;
  const rc = getArxConstants();
  const config = Uint32Array.from([
    stream.W0, stream.W1, stream.W2, stream.W3,
    stream.dseed, stream.keyA, stream.keyB,
    rc.A1, rc.A2, rc.B1, rc.B2
  ]);
  const decoder = new TextDecoder('ascii');
  const parts = [];
  let previous = stream.dseed;
  const chunkSize = 65536;
  try {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const count = Math.min(chunkSize, bytes.length - offset);
      const pads = new Uint32Array(count);
      fillRandomWords(pads);
      ex.tdev_reset();
      const inputPtr = ex.tdev_alloc(count);
      const padsPtr = ex.tdev_alloc(count * 4);
      const alphabetPtr = ex.tdev_alloc(alphabet.length);
      const sboxPtr = ex.tdev_alloc(sbox.length);
      const configPtr = ex.tdev_alloc(config.length * 4);
      const outputPtr = ex.tdev_alloc(count * 2);
      if (!inputPtr || !padsPtr || !alphabetPtr || !sboxPtr || !configPtr || !outputPtr) return null;
      const memory = new Uint8Array(ex.memory.buffer);
      memory.set(bytes.subarray(offset, offset + count), inputPtr);
      memory.set(new Uint8Array(pads.buffer), padsPtr);
      memory.set(alphabet, alphabetPtr);
      memory.set(sbox, sboxPtr);
      new Uint32Array(ex.memory.buffer, configPtr, config.length).set(config);
      const nextPrevious = ex.tdev_encode(
        inputPtr, count, padsPtr, alphabetPtr, alphabet.length,
        sboxPtr, configPtr, offset, previous, outputPtr
      );
      if (nextPrevious === 0xffffffff || nextPrevious > 65536) return null;
      const encoded = new Uint8Array(ex.memory.buffer, outputPtr, count * 2).slice();
      parts.push(decoder.decode(encoded));
      previous = nextPrevious;
    }
    return parts.join('');
  } catch {
    return null;
  }
}
function payloadAlphabetMatchesBytes(encoded, bytes, keys) {
  if (typeof encoded !== 'string' || encoded.length !== bytes.length * 2) return false;

  const alphabetIndex = Object.create(null);
  for (let i = 0; i < keys.alphabet.length; i++) alphabetIndex[keys.alphabet[i]] = i;

  const inverseSBox = new Uint8Array(256);
  for (let i = 0; i < 256; i++) inverseSBox[keys.payloadSBox[i]] = i;

  const { W0, W1, W2, W3, dseed, keyA, keyB } = keys.stream;
  let previous = dseed;
  let cachedBlock = -1;
  let streamBytes = null;

  for (let i = 0; i < bytes.length; i++) {
    const high = alphabetIndex[encoded[i * 2]];
    const low = alphabetIndex[encoded[i * 2 + 1]];
    if (high === undefined || low === undefined) return false;

    const packed = high * 94 + low;
    const encodedByte = packed % 256;
    const shifted = inverseSBox[encodedByte];
    const block = Math.floor(i / 16);

    if (block !== cachedBlock) {
      streamBytes = streamBlock(W0, W1, W2, W3, block);
      cachedBlock = block;
    }

    const d = ((shifted - streamBytes[i % 16]) % 256 + 256) % 256;
    const position = i + 1;
    const mask = diffusionMask(keyA, keyB, position);
    const plain = ((d - mask - previous) % 256 + 256) % 256;
    if (plain !== bytes[i]) return false;

    previous = (previous + d * 31 + (position % 251) * 17 + dseed * 7) % 65537;
  }

  return true;
}

function payloadAlphabetHasValidShape(encoded, keys, inputLength) {
  if (typeof encoded !== 'string' || encoded.length !== inputLength * 2) return false;
  const allowed = new Set(keys.alphabet);
  for (let index = 0; index < encoded.length; index++) {
    if (!allowed.has(encoded[index])) return false;
  }
  return true;
}

async function encodePayloadAlphabet(bytes, keys) {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);

  if (input.length >= 32768) {
    if (input.length >= 262144) {
      const nativeOutput = await encodePayloadAlphabetNative(input, keys);
      if (nativeOutput !== null && payloadAlphabetHasValidShape(nativeOutput, keys, input.length)) {
        if (process.env.TDEV_VM_ENCODER_VERIFY !== '1' || payloadAlphabetMatchesBytes(nativeOutput, input, keys)) {
          return nativeOutput;
        }
      }
      if (process.env.TDEV_VM_ENCODER_REQUIRED === '1') {
        throw new Error('The required native payload encoder did not produce a valid payload.');
      }
    }

    const wasmOutput = await encodePayloadAlphabetWasm(input, keys);
    if (wasmOutput !== null && payloadAlphabetMatchesBytes(wasmOutput, input, keys)) return wasmOutput;
  }

  const jsOutput = encodePayloadAlphabetJs(input, keys);
  if (!payloadAlphabetMatchesBytes(jsOutput, input, keys)) {
    throw new Error('Payload encoder self-check failed before runtime generation.');
  }
  return jsOutput;
}
function encodePayloadAlphabetJs(bytes, keys) {
  const alphabetBytes = Uint8Array.from(keys.alphabet, character => character.charCodeAt(0));
  const sbox = keys.payloadSBox;
  const output = new Uint8Array(bytes.length * 2);
  const { W0, W1, W2, W3, dseed, keyA, keyB } = keys.stream;
  let prev = dseed;
  let ksCache = null;
  let ksBlockIdx = -1;
  for (let base = 0; base < bytes.length; base += 8192) {
    const count = Math.min(8192, bytes.length - base);
    const randomWords = new Uint32Array(count);
    if (globalThis.crypto && globalThis.crypto.getRandomValues) {
      globalThis.crypto.getRandomValues(randomWords);
    } else {
      randomFillSync(randomWords);
    }
    for (let j = 0; j < count; j++) {
      const i = base + j;
      const p1 = i + 1;
      const mm = diffusionMask(keyA, keyB, p1);
      const d = ((bytes[i] + mm + prev) % 256 + 256) % 256;
      prev = (prev + d * 31 + (p1 % 251) * 17 + dseed * 7) % 65537;
      const bIdx = Math.floor(i / 16);
      if (bIdx !== ksBlockIdx) { ksCache = streamBlock(W0, W1, W2, W3, bIdx); ksBlockIdx = bIdx; }
      const s = (d + ksCache[i % 16]) % 256; // additive stream (mạnh tương đương XOR, decode không cần bit-op)
      const enc = sbox[s];
      const maxPad = Math.floor((94 * 94 - 1 - enc) / 256);
      const packed = enc + (randomWords[j] % (maxPad + 1)) * 256;
      output[i * 2] = alphabetBytes[Math.floor(packed / 94)];
      output[i * 2 + 1] = alphabetBytes[packed % 94];
    }
  }
  return new TextDecoder('ascii').decode(output);
}
// Mã hoá byte hằng số — 3 vòng mask phụ thuộc (ci, bi)
function constantByteMask(keys, constantIndex, byteIndex) {
  const mod = INSTRUCTION_GUARD_MODULUS;
  const mixMod = keys.operandRollModulus;
  const ciLow = constantIndex % mixMod;
  const biLow = byteIndex % mixMod;
  const ciHigh = Math.floor(constantIndex / mixMod) % mixMod;
  const biHigh = Math.floor(byteIndex / mixMod) % mixMod;
  let hash = (keys.firstKey * 4099 + keys.secondKey * 131 +
    keys.bytecodeKey * 17 + keys.operandKey * 7 +
    ciLow * 65599 + biLow * 131071 + ciHigh * 17 + biHigh * 31) % mod;
  hash = (hash * 257 + (ciLow * biLow) % mixMod +
    keys.rollSeed * 257 + keys.flowKeyA * 521 + keys.flowKeyB * 1031) % mod;
  hash = (hash * 257 + (ciLow * ciLow + biLow * biLow + ciHigh * biHigh) % mixMod +
    keys.bytecodeKey * 17 + keys.operandKey * 7) % mod;
  return Math.floor(hash % 256);
}

function encodeConstantByte(value, keys, constantIndex, byteIndex) {
  return xorByte(value, constantByteMask(keys, constantIndex, byteIndex));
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
  const maxJunk = Math.min(Math.max(Math.floor(n * junkRatio), n >= 8 ? 6 : n >= 4 ? 3 : 0), 64);
  if (maxJunk === 0) {
    for (const child of p.functions || []) injectJunkPrototype(child);
    return;
  }

  const rj1 = p.maxRegister + 1;
  const rj2 = p.maxRegister + 2;
  p.maxRegister += 2;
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

  const makeEdgeJunk = () => {
    switch (randomInteger(0, 4)) {
      case 0: return { name: 'NOP', a: 0, b: 0, c: 0, d: 0 };
      case 1: return { name: 'LOADNIL', a: rj1, b: 0, c: 0, d: 0 };
      case 2: return { name: 'MOVE', a: rj2, b: rj1, c: 0, d: 0 };
      case 3: return { name: 'LOADK', a: rj1, b: junkConstIdx[randomInteger(0, junkConstIdx.length - 1)], c: 0, d: 0 };
      default: return { name: 'MOVE', a: rj1, b: rj2, c: 0, d: 0 };
    }
  };

  const opcodes = [], regA = [], regB = [], regC = [], regD = [];
  const append = inst => {
    opcodes.push(inst.name);
    regA.push(inst.a);
    regB.push(inst.b);
    regC.push(inst.c);
    regD.push(inst.d);
  };
  const edgeBudget = Math.min(5, Math.max(1, Math.floor(maxJunk * 0.12)));
  const leadingJunk = randomInteger(1, edgeBudget);
  const trailingJunk = randomInteger(1, Math.min(edgeBudget, maxJunk - leadingJunk));
  let inserted = 0;
  for (let i = 0; i < leadingJunk; i++) {
    append(makeEdgeJunk());
    inserted++;
  }

  const middleBudget = maxJunk - leadingJunk - trailingJunk;
  const insertionCount = Math.min(middleBudget, n, Math.max(1, Math.floor(n / 1000)));
  const insertionPoints = new Set();
  for (let slot = 0; slot < insertionCount; slot++) {
    const start = Math.floor(slot * n / insertionCount);
    const end = Math.max(start, Math.floor((slot + 1) * n / insertionCount) - 1);
    insertionPoints.add(randomInteger(start, end));
  }

  const junkBefore = new Array(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    if (insertionPoints.has(i) && inserted + trailingJunk < maxJunk) {
      const inst = makeJunk();
      const group = (inst.name === 'ADD' || inst.name === 'SUB') ? [
        { name: 'LOADK', a: inst.b, b: junkConstIdx[randomInteger(0, junkConstIdx.length - 1)], c: 0, d: 0 },
        { name: 'LOADK', a: inst.c, b: junkConstIdx[randomInteger(0, junkConstIdx.length - 1)], c: 0, d: 0 },
        inst
      ] : [inst];
      const available = maxJunk - inserted - trailingJunk;
      const safeGroup = group.length <= available
        ? group
        : [{ name: 'NOP', a: 0, b: 0, c: 0, d: 0 }];
      for (const junk of safeGroup) {
        append(junk);
        inserted++;
      }
    }
    junkBefore[i] = inserted;
    append({
      name: p.soa.opcodes[i],
      a: p.soa.regA[i],
      b: p.soa.regB[i],
      c: p.soa.regC[i],
      d: p.soa.regD[i]
    });
  }
  junkBefore[n] = inserted;
  for (let i = 0; i < trailingJunk; i++) append(makeEdgeJunk());
  p.soa = { opcodes, regA, regB, regC, regD };

  for (let i = 0; i < n; i++) {
    const newIdx = i + junkBefore[i];
    const name = p.soa.opcodes[newIdx];
    const field = name === 'JMP' ? 'regA' :
      name === 'JMPIF' || name === 'JMPIFNOT' ? 'regB' :
      name === 'FORLOOP' ? 'regD' :
      name === 'TFORLOOP' ? 'regC' : null;
    if (!field) continue;
    const target = p.soa[field][newIdx];
    if (target === undefined || target === 0) continue;
    p.soa[field][newIdx] = target <= n
      ? target + junkBefore[target - 1]
      : n + inserted + trailingJunk + 1;
  }

  for (const child of p.functions || []) injectJunkPrototype(child);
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
        new Set(c.operandLayout).size !== 4 || c.operandLayout.some(value => !Number.isInteger(value) || value < 1 || value > 4) ||
        !Number.isSafeInteger(c.guardSeed) || c.guardSeed < 1 || c.guardSeed >= INSTRUCTION_GUARD_MODULUS) vmInvariantFailure();
    const operandLayout = c.operandLayout;
    for (const lane of operandLayout) appendVarint(out, lane);
    appendVarint(out, c.guardSeed);
    appendVarint(out, c.opcodeSalt);
    const layoutMix = (operandLayout[0] * 17 + operandLayout[1] * 31 + operandLayout[2] * 47 + operandLayout[3] * 61 + c.registerOffset * 3 + vmKind * 11 + (c.opcodeSalt % 256) * 17 + Math.floor(c.opcodeSalt / 256) * 31) % 256;
    let operandRoll = (keys.rollSeed * 29 + keys.operandKey * 17 + keys.flowKeyA * 13 + c.maxRegister * 7 + c.parameterCount * 19 + c.registerOffset * 3 + vmKind * 11 + layoutMix) % keys.operandRollModulus;
    for (let i = 0; i < c.soa.opcodes.length; i++) {
      const pos = i + 1;
      const opcode = opcodeMap[c.soa.opcodes[i]];
      const fieldA = c.soa.regA[i], fieldB = c.soa.regB[i];
      const fieldC = c.soa.regC[i], fieldD = c.soa.regD[i];
      const storedGuard = calculateInstructionGuard(opcode, [fieldA, fieldB, fieldC, fieldD], pos, c.guardSeed, keys.flowGuard.table, keys.operandRollModulus);
      appendVarint(out, storedGuard);
      const opcodeKey = xorByte(keys.bytecodeKey, (pos * 53 + keys.operandKey * 7 + storedGuard + layoutMix) % 256);
      const encodedOpcode = xorByte(opcode, opcodeKey);
      appendVarint(out, encodedOpcode);
      for (let fi = 0; fi < 4; fi++) {
        const logicalField = operandLayout[fi];
        const fieldValue = logicalField === 1 ? fieldA : logicalField === 2 ? fieldB : logicalField === 3 ? fieldC : fieldD;
        const mask = xorByte(keys.bytecodeKey, (pos * 37 + keys.operandKey + (fi + 1) * 53 + pos * fi * 7 + (operandRoll % 256)) % 256);
        const encodedField = xorInt(fieldValue, mask);
        appendVarint(out, encodedField);
        operandRoll = (operandRoll * 131 + (encodedField % 256) + encodedOpcode * 17 +
          (storedGuard % keys.operandRollModulus) + (fi + 1) * 19 + pos) % keys.operandRollModulus;
      }
    }
    appendVarint(out, c.constants.length);
    for (let ci = 0; ci < c.constants.length; ci++) {
      const k = c.constants[ci];
      if (k.type === 'String') {
        appendVarint(out, 1);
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
          for (const cut of sorted) { bounds.push(cut - prevCut); prevCut = cut; }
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
        appendBytes(out, stringToUtf8Bytes(k.text || (Object.is(k.value, -0) ? '-0.0' : String(k.value))).map((byte, bi) => encodeConstantByte(byte, keys, ci + 1, bi + 1)));
      } else if (k.type === 'Boolean') {
        appendVarint(out, 3);
        appendVarint(out, encodeConstantByte(k.value ? 1 : 0, keys, ci + 1, 1));
      } else appendVarint(out, 0);
    }
    appendVarint(out, c.functions.length);
    for (const child of c.functions) write(child);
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
  add(keys.operandRollModulus);
  const opcodeMap = vmKind === 2 ? opcodeMaps.ONYX : opcodeMaps.OPAL;
  if (!Array.isArray(p.operandLayout) || p.operandLayout.length !== 4 ||
      new Set(p.operandLayout).size !== 4 || p.operandLayout.some(value => !Number.isInteger(value) || value < 1 || value > 4)) {
    throw new Error('Prototype operand layout is missing or invalid.');
  }
  for (const lane of p.operandLayout) add(lane);
  add(p.guardSeed);
  add(p.opcodeSalt);
  const layoutMix = (p.operandLayout[0] * 17 + p.operandLayout[1] * 31 + p.operandLayout[2] * 47 + p.operandLayout[3] * 61 + p.registerOffset * 3 + vmKind * 11 + (p.opcodeSalt % 256) * 17 + Math.floor(p.opcodeSalt / 256) * 31) % 256;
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
    const storedGuard = calculateInstructionGuard(opcode, [fieldA, fieldB, fieldC, fieldD], pos, p.guardSeed, keys.flowGuard.table, keys.operandRollModulus);
    const opcodeKey = xorByte(keys.bytecodeKey, (pos * 53 + keys.operandKey * 7 + storedGuard + layoutMix) % 256);
    const encodedOpcode = xorByte(opcode, opcodeKey);
    add(storedGuard);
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

function luaErrBytes(s) {
  return `__fail(${encodeBootstrapLiteral(String(s))},0)`;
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

// ---------- biểu đồ bucket cho dispatch ----------
function assignOpcodeBuckets(opcodeMap) {
  const names = Object.keys(opcodeMap);
  const buckets = {};
  const counts = [0, 0, 0];
  for (const n of names) {
    const b = randomInteger(1, 3);
    buckets[n] = b;
    counts[b - 1]++;
  }
  for (let b = 0; b < 3; b++) {
    if (counts[b] === 0) {
      const donorIdx = [0, 1, 2].filter(i => i !== b && counts[i] > 1)[0];
      if (donorIdx !== undefined) {
        const donorName = names.find(n => buckets[n] === donorIdx + 1);
        if (donorName) { buckets[donorName] = b + 1; counts[donorIdx]--; counts[b]++; }
      }
    }
  }
  return buckets;
}

function buildWeightedDispatchTree(entries, fallback) {
  const sorted = entries.slice().sort((a, b) => a.dispatchId - b.dispatchId);

  const buildFlat = (lo, hi) => {
    if (lo > hi) return fallback;
    let chain = '';
    for (let index = lo; index <= hi; index++) {
      const entry = sorted[index];
      chain += (index === lo ? 'if ' : 'elseif ') +
        '__op==' + entry.dispatchId + ' then ' + entry.body + ' ';
    }
    return chain + 'else ' + fallback + ' end';
  };

  const build = (lo, hi, depth) => {
    if (lo > hi) return fallback;
    const length = hi - lo + 1;
    if (depth >= 4 || length <= 3) return buildFlat(lo, hi);

    let totalWeight = 0;
    for (let index = lo; index <= hi; index++) {
      totalWeight += Math.max(1, sorted[index].w || 1);
    }

    let accumulatedWeight = 0;
    let pivot = lo;
    for (let index = lo; index <= hi; index++) {
      accumulatedWeight += Math.max(1, sorted[index].w || 1);
      pivot = index;
      if (accumulatedWeight * 2 >= totalWeight) break;
    }

    const quarter = Math.floor((length - 1) / 4);
    const minimumPivot = lo + quarter;
    const maximumPivot = hi - quarter;
    pivot = Math.max(minimumPivot, Math.min(maximumPivot, pivot));

    const entry = sorted[pivot];
    const left = build(lo, pivot - 1, depth + 1);
    const right = build(pivot + 1, hi, depth + 1);
    return 'if __op==' + entry.dispatchId + ' then ' + entry.body +
      ' elseif __op<' + entry.dispatchId + ' then ' + left + ' else ' + right + ' end';
  };

  return build(0, sorted.length - 1, 0);
}

// ---------- biến thể thân lệnh (VM mutation) ----------
function buildDispatchBodies(maxRegister, buckets, opcodeMap, noiseModulus, dispatchIdMap) {
  let tmpCounter = 0;
  const tmp = () => '__t' + (++tmpCounter) + 'q';
  const junk = () => {
    if (randomInteger(0, 9) >= 5) return '';
    const rr = randomInteger(1, Math.max(1, Math.min(maxRegister, 2048)));
    const u = tmp();
    const kind = randomInteger(0, 2);
    if (kind === 0) return `local ${u}=__get(__r,${rr});`;
    // type-guard: register có thể chứa table/string/boolean — chỉ tính toán khi là number
    if (kind === 1) return `local ${u}=type(__get(__r,${rr}))=="number" and __floor(__get(__r,${rr})*1.0)%11 or 3;`;
    return `local ${u}=__x32((__get(__r,${rr}) and 1 or 0),${randomInteger(0, 255)});`;
  };

  const binV = opExpr => [
    `__set(__r,__a,${opExpr('__get(__r,__b)', '__get(__r,__c)')});`,
    t => { const x = t(), y = t(); return `local ${x}=__get(__r,__b);local ${y}=__get(__r,__c);__set(__r,__a,${opExpr(x, y)});`; }
  ];
  const unaV = opExpr => [
    `__set(__r,__a,${opExpr('__get(__r,__b)')});`,
    t => { const x = t(); return `local ${x}=__get(__r,__b);__set(__r,__a,${opExpr(x)});`; }
  ];

  const CALL_BODY = 'local __fn=__get(__r,__a);local __args={["n"]=0};for __i=1,__b-1 do __args.n=__args.n+1;__args[__args.n]=__get(__r,__a+__i) end;local __res=__pack(__fn(__unpack(__args,1,__args.n)));if __c==65535 then __set(__r,__a,{[__VARARG_TAG]=true,["values"]=__res}) elseif __c>0 then for __i=1,__c do __set(__r,__a+__i-1,__res[__i]) end end;';
  const CALLVAR_BODY = 'local __fn=__get(__r,__a);local __args={["n"]=0};local __n=__b-1;for __i=1,__n do local __v=__get(__r,__a+__i);if __i==__n and type(__v)==__typeTable and __v[__VARARG_TAG] then local __vv=__v.values;for __j=1,__vv.n do __args.n=__args.n+1;__args[__args.n]=__vv[__j] end else __args.n=__args.n+1;__args[__args.n]=__v end end;local __res=__pack(__fn(__unpack(__args,1,__args.n)));if __c==65535 then __set(__r,__a,{[__VARARG_TAG]=true,["values"]=__res}) elseif __c>0 then for __i=1,__c do __set(__r,__a+__i-1,__res[__i]) end end;';
  const CLOSURE_BODY = 'local __ch=__p[12][__b];local __cap={};for __i=1,#__ch[5] do local __d=__ch[5][__i];if __d[1]==0 then local __cell=__r[__d[2]];if not __cell then __cell={};__r[__d[2]]=__cell end;__cap[__i]=__cell else __cap[__i]=__up[__d[2]] end end;__set(__r,__a,function(...) return __VM(__ch,{...},__cap,...) end);';
  const FORPREP_BODY = 'local __stv=__get(__r,__c);if __stv==0 then ' + luaErrBytes("'for' step is zero") + ' end;__set(__r,__a,__get(__r,__a)-__stv);';
  const SETLIST_BODY = 'local __v=__get(__r,__c);local __t=__get(__r,__a);if __v and __v[__VARARG_TAG] then local __values=__v.values;for __i=1,__values.n do __t[__b+__i-1]=__values[__i] end;__t.n=__values.n else __t[__b]=__v end;';

  const V = {
    LOADK: ['__set(__r,__a,__read(__p,__b));', t => { const x = t(); return `local ${x}=__read(__p,__b);__set(__r,__a,${x});`; }],
    MOVE: ['__set(__r,__a,__get(__r,__b));', t => { const x = t(); return `local ${x}=__get(__r,__b);__set(__r,__a,${x});`; }],
    LOADNIL: ['__set(__r,__a,nil);', t => { const x = t(); return `local ${x}=nil;__set(__r,__a,${x});`; }],
    LOADBOOL: ['__set(__r,__a,__b~=0);', t => { const x = t(); return `local ${x}=(0~=__b);__set(__r,__a,${x});`; }],
    JMP: ['__pc=__a;', t => { const x = t(); return `local ${x}=__a;__pc=${x};`; }],
    JMPIF: ['if __get(__r,__a) then __pc=__b end;', t => { const x = t(); return `local ${x}=__get(__r,__a);if ${x} then __pc=__b end;`; }],
    JMPIFNOT: ['if not __get(__r,__a) then __pc=__b end;', t => { const x = t(); return `local ${x}=__get(__r,__a);if not ${x} then __pc=__b end;`; }],
    TEST: ['if (not not __get(__r,__a))~=(__b~=0) then __pc=__pc+1 end;'],
    TESTSET: ['if (not not __get(__r,__b))==(__c~=0) then __set(__r,__a,__get(__r,__b)) else __pc=__pc+1 end;'],
    CALL: [CALL_BODY],
    CALLVAR: [CALLVAR_BODY],
    RETURN: ['local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;return __unpack(__vs,1,__b);'],
    RETURNVAR: ['local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;for __i=1,__varargCount do __vs[__b+__i]=__varargs[__i] end;return __unpack(__vs,1,__b+__varargCount);'],
    RETURNMULTI: ['local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;local __tail=__get(__r,__c);if __tail and __tail[__VARARG_TAG] then __tail=__tail.values end;local __count=__tail and (__tail.n or #__tail) or 0;for __i=1,__count do __vs[__b+__i]=__tail[__i] end;return __unpack(__vs,1,__b+__count);'],
    GETGLOBAL: ['__set(__r,__a,__env[__read(__p,__b)]);', t => { const x = t(); return `local ${x}=__read(__p,__b);__set(__r,__a,__env[${x}]);`; }],
    SETGLOBAL: ['__env[__read(__p,__b)]=__get(__r,__a);', t => { const x = t(); return `local ${x}=__get(__r,__a);__env[__read(__p,__b)]=${x};`; }],
    GETTABLE: ['__set(__r,__a,__get(__r,__b)[__get(__r,__c)]);', t => { const x = t(), y = t(); return `local ${x}=__get(__r,__b);local ${y}=__get(__r,__c);__set(__r,__a,${x}[${y}]);`; }],
    SETTABLE: ['__get(__r,__a)[__get(__r,__b)]=__get(__r,__c);', t => { const x = t(), y = t(), z = t(); return `local ${x}=__get(__r,__a);local ${y}=__get(__r,__b);local ${z}=__get(__r,__c);${x}[${y}]=${z};`; }],
    NEWTABLE: ['__set(__r,__a,{});', t => { const x = t(); return `local ${x}={};__set(__r,__a,${x});`; }],
    NEWBOX: ['__r[__a]={};'],
    SELF: ['local __o=__get(__r,__b);__set(__r,__a,__o[__get(__r,__c)]);__set(__r,__a+1,__o);'],
    CLOSURE: [CLOSURE_BODY],
    VARARG: ['for __i=0,__b-1 do __set(__r,__a+__i,__varargs[__i+1]) end;'],
    VARARGTABLE: ['__set(__r,__a,{[__VARARG_TAG]=true,["values"]=__varargs});'],
    SETLIST: [SETLIST_BODY],
    FORPREP: [FORPREP_BODY],
    FORLOOP: ['local __s=__get(__r,__c);local __n=__get(__r,__a)+__s;if __p[15][__a] then __r[__a]={__n} else __set(__r,__a,__n) end;if (__s>=0 and __n<=__get(__r,__b)) or (__s<0 and __n>=__get(__r,__b)) then __pc=__d end;'],
    TFORPREP: ['__set(__r,__a,__get(__r,__a)-__get(__r,__c));'],
    TFORLOOP: ['local __it=__get(__r,__a);local __st=__get(__r,__a+1);local __ct=__get(__r,__a+2);local __vs={__it(__st,__ct)};__set(__r,__a+2,__vs[1]);if __vs[1]~=nil then for __i=1,__b do local __ri=__a+2+__i;if __p[15][__ri] then __r[__ri]={__vs[__i]} else __set(__r,__ri,__vs[__i]) end end;__pc=__c end;'],
    TOSTRING: ['__set(__r,__a,__to(__get(__r,__b)));'],
    GENFORPREP: [`local __v=__get(__r,__a);local __mt=__getmeta and __getmeta(__v);local __it=type(__mt)=="table" and __mt.__iter;if __it then local __f,__s,__c=__it(__v);__set(__r,__a,__f);__set(__r,__a+1,__s);__set(__r,__a+2,__c) elseif type(__v)=="table" then local __limit=#__v;local __index=0;local __cursor=nil;local function __tableIter()__index=__index+1;if __index<=__limit and __v[__index]~=nil then return __index,__v[__index] end;while true do local __key,__value=__next(__v,__cursor);__cursor=__key;if __key==nil then return nil end;if type(__key)~="number" or __key%1~=0 or __key<1 or __key>__limit then return __key,__value end end end;__set(__r,__a,__tableIter);__set(__r,__a+1,nil);__set(__r,__a+2,nil) elseif type(__v)~="function" then ${luaErrBytes('Luau generalized iteration requires a table, function, or __iter') } end;`],
    NOP: ['', 'do end;'],
    HALT: ['return;'],
    GETUPVAL: ['__set(__r,__a,__up[__b] and __up[__b][1]);', t => { const x = t(); return `local ${x}=__up[__b] and __up[__b][1];__set(__r,__a,${x});`; }],
    SETUPVAL: ['if __up[__b] then __up[__b][1]=__get(__r,__a) end;'],
    GHOST_MIX: [`local __gx=__get(__r,__b);local __gy=__get(__r,__c);if type(__gx)=="number" and type(__gy)=="number" then __set(__r,__a,(__gx*257.0+__gy*17.0)%${noiseModulus}.0) else __set(__r,__a,__gx) end;`],
    GHOST_FOLD: [`local __gx=__get(__r,__b);local __gy=__get(__r,__c);if type(__gx)=="number" and type(__gy)=="number" then __set(__r,__a,(__gx+__gy*31.0)%${noiseModulus}.0) else __set(__r,__a,__gy) end;`],
    GHOST_ROUTE: [`local __gx=__get(__r,__a);local __gy=__get(__r,__b);if type(__gx)=="number" and type(__gy)=="number" then local __gz=(__gx*3.0+__gy*5.0)%${noiseModulus}.0 end;`]
  };
  V.ADD = binV((x, y) => `(${x}+${y})`);
  V.SUB = binV((x, y) => `(${x}-${y})`);
  V.MUL = binV((x, y) => `(${x}*${y})`);
  V.DIV = binV((x, y) => `(${x}/${y})`);
  V.IDIV = binV((x, y) => `__idiv(${x},${y})`);
  V.MOD = binV((x, y) => `(${x}%${y})`);
  V.POW = binV((x, y) => `(${x}^${y})`);
  V.CONCAT = binV((x, y) => `(${x}..${y})`);
  V.EQ = binV((x, y) => `(${x}==${y})`);
  V.NEQ = binV((x, y) => `(${x}~=${y})`);
  V.LT = binV((x, y) => `(${x}<${y})`);
  V.LE = binV((x, y) => `(${x}<=${y})`);
  V.GT = binV((x, y) => `(${x}>${y})`);
  V.GE = binV((x, y) => `(${x}>=${y})`);
  V.BAND = binV((x, y) => `__band(${x},${y})`);
  V.BOR = binV((x, y) => `__bor(${x},${y})`);
  V.BXOR = binV((x, y) => `__x32(${x},${y})`);
  V.SHL = binV((x, y) => `__shl(${x},${y})`);
  V.SHR = binV((x, y) => `__shr(${x},${y})`);
  V.UNM = unaV(x => `(-${x})`);
  V.LEN = unaV(x => `(#${x})`);
  V.NOT = unaV(x => `(not ${x})`);
  V.BNOT = unaV(x => `__bitnot(${x})`);

  const binaryExpressions = {
    ADD:(x,y)=>'('+x+'+'+y+')', SUB:(x,y)=>'('+x+'-'+y+')',
    MUL:(x,y)=>'('+x+'*'+y+')', DIV:(x,y)=>'('+x+'/'+y+')',
    IDIV:(x,y)=>'__idiv('+x+','+y+')', MOD:(x,y)=>'('+x+'%'+y+')',
    POW:(x,y)=>'('+x+'^'+y+')', CONCAT:(x,y)=>'('+x+'..'+y+')',
    EQ:(x,y)=>'('+x+'=='+y+')', NEQ:(x,y)=>'('+x+'~='+y+')',
    LT:(x,y)=>'('+x+'<'+y+')', LE:(x,y)=>'('+x+'<='+y+')',
    GT:(x,y)=>'('+x+'>'+y+')', GE:(x,y)=>'('+x+'>='+y+')',
    BAND:(x,y)=>'__band('+x+','+y+')', BOR:(x,y)=>'__bor('+x+','+y+')',
    BXOR:(x,y)=>'__x32('+x+','+y+')', SHL:(x,y)=>'__shl('+x+','+y+')',
    SHR:(x,y)=>'__shr('+x+','+y+')'
  };
  for (const [name, expr] of Object.entries(binaryExpressions)) {
    V['MUT_'+name] = V[name].concat([
      t => { const x=t(),y=t(),z=t(); return 'local '+x+'=__get(__r,__b);local '+y+'=__get(__r,__c);local '+z+'='+expr(x,y)+';__set(__r,__a,'+z+');'; }
    ]);
    V['STACK_'+name] = V[name];
  }
  const unaryExpressions = {
    UNM:x=>'(-'+x+')', LEN:x=>'(#'+x+')',
    NOT:x=>'(not '+x+')', BNOT:x=>'__bitnot('+x+')'
  };
  for (const [name, expr] of Object.entries(unaryExpressions)) {
    V['MUT_'+name] = V[name].concat([
      t => { const x=t(),y=t(); return 'local '+x+'=__get(__r,__b);local '+y+'='+expr(x)+';__set(__r,__a,'+y+');'; }
    ]);
    V['STACK_'+name] = V[name];
  }
  V.MUT_GETTABLE = V.GETTABLE.concat([
    t => { const x=t(),y=t(),z=t(); return 'local '+x+'=__get(__r,__b);local '+y+'=__get(__r,__c);local '+z+'='+x+'['+y+'];__set(__r,__a,'+z+');'; }
  ]);
  V.STACK_GETTABLE = V.GETTABLE;
  V.MUT_SETTABLE = V.SETTABLE.concat([
    t => { const x=t(),y=t(),z=t(); return 'local '+x+'=__get(__r,__a);local '+y+'=__get(__r,__b);local '+z+'=__get(__r,__c);'+x+'['+y+']='+z+';'; }
  ]);
  V.STACK_SETTABLE = V.SETTABLE;
  V.MUT_MOVE = V.MOVE.concat([
    t => { const x=t(),y=t(); return 'local '+x+'=__get(__r,__b);local '+y+'='+x+';__set(__r,__a,'+y+');'; }
  ]);
  V.MUT_LOADK = V.LOADK.concat([
    t => { const x=t(),y=t(); return 'local '+x+'=__read(__p,__b);local '+y+'='+x+';__set(__r,__a,'+y+');'; }
  ]);


  const buildSuperoperatorTree = (entries, depth = 0) => {
    if (!entries.length) return luaErrBytes('Invalid superoperator');
    if (depth >= 2 || entries.length <= 3) {
      return entries.map((entry, index) =>
        (index === 0 ? 'if ' : 'elseif ') + '__sop==' + entry.index +
        ' then __sv=' + entry.expression('__sl','__sr')
      ).join(' ') + ' else ' + luaErrBytes('Invalid superoperator') + ' end';
    }
    const middle = Math.floor(entries.length / 2);
    const entry = entries[middle];
    const left = buildSuperoperatorTree(entries.slice(0, middle), depth + 1);
    const right = buildSuperoperatorTree(entries.slice(middle + 1), depth + 1);
    return 'if __sop==' + entry.index + ' then __sv=' + entry.expression('__sl','__sr') +
      ' elseif __sop<' + entry.index + ' then ' + left + ' else ' + right + ' end';
  };
  const superoperatorEntries = SUPER_BINARY_NAMES.map((name,index) => ({
    index,
    expression: binaryExpressions[name]
  }));
  const superoperatorTree = buildSuperoperatorTree(superoperatorEntries);
  V.SUPER_MOVE = [
    'local __sl=__get(__r,__b);local __sr=__get(__r,__c);local __sop=__d%32;local __dst=__floor(__d/32);local __sv=nil;' +
    superoperatorTree + ';' +
    '__set(__r,__a,__sv);__set(__r,__dst,__sv);'
  ];
  V.SUPER_UNARY_MOVE = [
    'local __su=__get(__r,__b);local __sop=__d%8;local __dst=__floor(__d/8);local __sv=nil;if __sop==0 then __sv=(-__su) elseif __sop==1 then __sv=(#__su) elseif __sop==2 then __sv=(not __su) elseif __sop==3 then __sv=__bitnot(__su) else __invalidOpcode() end;__set(__r,__a,__sv);__set(__r,__dst,__sv);'
  ];

  // Chọn biến thể + rác cho từng opcode
  // Handler nóng: KHÔNG chèn rác (chạy mỗi iteration trong loop) + sắp theo tần suất
  const HOT_OPS = new Set(['MOVE','JMP','JMPIF','JMPIFNOT','FORLOOP','FORPREP','TFORLOOP','CALL','CALLVAR','RETURN','RETURNVAR','RETURNMULTI','VARARG','TEST','TESTSET','GETUPVAL','SETUPVAL','ADD','SUB','MUL','EQ','NEQ','LT','LE','GT','GE',...Object.keys(VM_POLYMORPHIC_BASE),...Object.keys(VM_STACK_BASE),'SUPER_MOVE','SUPER_UNARY_MOVE']);
  const FREQ = { MOVE: 100, ADD: 80, SUB: 70, GETGLOBAL: 75, CALL: 75, LOADK: 70, GETTABLE: 65, SETTABLE: 55, JMPIF: 55, JMPIFNOT: 55, FORLOOP: 60, MUL: 50, CONCAT: 45, EQ: 45, LT: 45, LE: 45, CLOSURE: 30, NEWTABLE: 30, SELF: 35, RETURN: 50, SETGLOBAL: 35, GETUPVAL: 40, SETLIST: 25, SUPER_MOVE: 30, SUPER_UNARY_MOVE: 24 };
  const handlerOf = {};
  for (const name of VM_OPCODE_NAMES) {
    const vs = V[name];
    if (!vs) throw new Error('Thiếu handler: ' + name);
    const v = vs[randomInteger(0, vs.length - 1)];
    const text = typeof v === 'function' ? v(tmp) : v;
    handlerOf[name] = (HOT_OPS.has(name) ? '' : junk()) + text;
  }

  // Phân bucket và tạo chuỗi dispatch (xáo trộn trong bucket nhưng ưu tiên tần suất)
  const byBucket = { 1: [], 2: [], 3: [] };
  for (const name of VM_OPCODE_NAMES) byBucket[buckets[name]].push(name);
  const chains = {};
  for (const bk of [1, 2, 3]) {
    const entries = byBucket[bk].map(n => ({ n, num: opcodeMap[n], dispatchId: dispatchIdMap.get(opcodeMap[n]), body: handlerOf[n], w: FREQ[n] || 20 }));
    chains[bk] = buildWeightedDispatchTree(entries, '__invalidOpcode()');
  }
  return chains;
}

// ---------- sinh runtime hoàn chỉnh ----------
// 1.0.2: giữ region trong 96-128 KiB (bước 16 KiB) để giới hạn số tag HMAC
// cho payload lớn; vẫn thay đổi kích thước theo từng build, nhưng tránh trường hợp
// Lua 5.1 thuần phải xác thực quá nhiều region nhỏ trong giai đoạn khởi động.
const PAYLOAD_REGION_AUTH_MIN_BYTES = 98304;
const PAYLOAD_REGION_AUTH_MAX_BYTES = 131072;
const PAYLOAD_REGION_AUTH_STEP_BYTES = 16384;
const PAYLOAD_REGION_AUTH_DOMAIN = Buffer.from('TDEV_REGION_AUTH_V1\0', 'ascii');
const REGION_SHA256_K = [1116352408,1899447441,3049323471,3921009573,961987163,1508970993,2453635748,2870763221,3624381080,310598401,607225278,1426881987,1925078388,2162078206,2614888103,3248222580,3835390401,4022224774,264347078,604807628,770255983,1249150122,1555081692,1996064986,2554220882,2821834349,2952996808,3210313671,3336571891,3584528711,113926993,338241895,666307205,773529912,1294757372,1396182291,1695183700,1986661051,2177026350,2456956037,2730485921,2820302411,3259730800,3345764771,3516065817,3600352804,4094571909,275423344,430227734,506948616,659060556,883997877,958139571,1322822218,1537002063,1747873779,1955562222,2024104815,2227730452,2361852424,2428436474,2756734187,3204031479,3329325298];
const REGION_SHA256_INITIAL = [1779033703,3144134277,1013904242,2773480762,1359893119,2600822924,528734635,1541459225];

export function createPayloadRegionAuthentication(encodedPayload, keys) {
  if (typeof encodedPayload !== 'string' || encodedPayload.length === 0 || !keys || !keys.integrity) {
    throw new TypeError('Region authentication requires a payload and integrity keys.');
  }
  const key = Buffer.alloc(32);
  const suppliedBuildId = keys.watermarkId;
  const buildId = suppliedBuildId instanceof Uint8Array && suppliedBuildId.length === 16
    ? Buffer.from(suppliedBuildId)
    : Buffer.alloc(16);
  const domainSuffix = Buffer.alloc(12);
  randomFillSync(key);
  if (!(suppliedBuildId instanceof Uint8Array && suppliedBuildId.length === 16)) randomFillSync(buildId);
  randomFillSync(domainSuffix);
  const domain = Buffer.concat([PAYLOAD_REGION_AUTH_DOMAIN, domainSuffix]);
  const regionSize = randomInteger(
    PAYLOAD_REGION_AUTH_MIN_BYTES / PAYLOAD_REGION_AUTH_STEP_BYTES,
    PAYLOAD_REGION_AUTH_MAX_BYTES / PAYLOAD_REGION_AUTH_STEP_BYTES
  ) * PAYLOAD_REGION_AUTH_STEP_BYTES;
  const tags = [];
  for (let offset = 0, index = 1; offset < encodedPayload.length; offset += regionSize, index++) {
    const region = Buffer.from(encodedPayload.slice(offset, offset + regionSize), 'ascii');
    const header = Buffer.allocUnsafe(8);
    header.writeUInt32BE(index, 0);
    header.writeUInt32BE(region.length, 4);
    const authenticatedHeader = Buffer.concat([domain, buildId, header]);
    const tag = createHmac('sha256', key)
      .update(authenticatedHeader)
      .update(region)
      .digest();
    tags.push(Array.from(tag));
  }
  return {
    key: Array.from(key),
    buildId: Array.from(buildId),
    domain: Array.from(domain),
    tags,
    regionSize,
    roundMask: randomInteger(1, 4294967295)
  };
}

function buildPayloadRegionAuthRuntime(metadata) {
  const xorMultiplier = randomInteger(0, 127) * 2 + 1;
  const xorOffset = randomInteger(0, 255);
  const andMultiplier = randomInteger(0, 127) * 2 + 1;
  const andOffset = randomInteger(0, 255);
  const maskedRoundConstants = REGION_SHA256_K.map(value => ((value ^ metadata.roundMask) >>> 0));
  const maskedInitialState = REGION_SHA256_INITIAL.map(value => ((value ^ metadata.roundMask) >>> 0));
  const testKey = Array(20).fill(0x0b);
  const testDigest = Array.from(Buffer.from('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7', 'hex'));
  const tagEntries = metadata.tags.map(tag => luaByteStringLiteral(tag)).join(',');
  const nativeBitProgram = encodeBootstrapLiteral(
    'return {function(a,b)return (a ~ b) & 4294967295 end,function(a,b)return (a & b) & 4294967295 end,function(a,b)return (a | b) & 4294967295 end}'
  );
  return [
    'local __regionKey=' + luaByteStringLiteral(metadata.key),
    'local __regionBuildId=' + luaByteStringLiteral(metadata.buildId),
    'local __regionDomain=' + luaByteStringLiteral(metadata.domain),
    'local __regionTags={' + tagEntries + '}',
    'local __regionSize=' + encodeNumberExpression(metadata.regionSize),
    'local __regionRoundMask=' + encodeNumberExpression(metadata.roundMask),
    'local __regionRoundEncoded={' + maskedRoundConstants.join(',') + '}',
    'local __regionInitialEncoded={' + maskedInitialState.join(',') + '}',
    'local __regionBitFactory=__loadstring or __load;local __regionNativeOps=nil;if __regionBitFactory then local __regionChunk=__regionBitFactory(' + nativeBitProgram + ');if __regionChunk then local __regionCandidate=__regionChunk();if type(__regionCandidate)==' + luaQuotedStringLiteral('table') + ' and type(__regionCandidate[1])==' + luaQuotedStringLiteral('function') + ' and type(__regionCandidate[2])==' + luaQuotedStringLiteral('function') + ' and type(__regionCandidate[3])==' + luaQuotedStringLiteral('function') + ' then __regionNativeOps=__regionCandidate end end end',
    'local __regionAndLut={};for __ri=0,255 do local __ra=__floor(__ri/16);local __rb=__ri%16;local __rx,__ry=__ra,__rb;local __a,__p=0,1;for __bi=1,4 do local __bx=__rx%2;local __by=__ry%2;if __bx==1 and __by==1 then __a=__a+__p end;__rx=__floor(__rx/2);__ry=__floor(__ry/2);__p=__p*2 end;__regionAndLut[(__ri*' + andMultiplier + '+' + andOffset + ')%256+1]=__a end',
    'local __regionLookupReady=true',

    // 1.0.1: bỏ đường nibble per-call (~130 ops/phép); thay bằng byte-pair LUT
    // 65536 mục build lazily 1 lần (~15 ops/phép XOR/AND trên đường pure-Lua).
    'local __rAL=nil;local __regionEnsureByteLuts=function()if __rAL then return end;__rAL={};for __ba=0,255 do local __bah=__floor(__ba/16);local __bal=__ba%16;for __bb=0,255 do local __bbh=__floor(__bb/16);local __bbl=__bb%16;local __bidx=__ba*256+__bb;__rAL[__bidx]=__regionAndLut[((__bah*16+__bbh)*' + andMultiplier + '+' + andOffset + ')%256+1]*16+__regionAndLut[((__bal*16+__bbl)*' + andMultiplier + '+' + andOffset + ')%256+1] end end;__regionAndLut=nil end',
    'local __regionXor=function(a,b)return __u32(__XOR(a,b))end',
    'local __regionAnd=function(a,b)if __regionNativeOps then return __u32(__regionNativeOps[2](a,b))end;if __bitlib and __bitlib.band then return __u32(__bitlib.band(a,b))end;if not __rAL then __regionEnsureByteLuts() end;a=__u32(a);b=__u32(b);local a0=a%256;local a1=__floor(a/256)%256;local a2=__floor(a/65536)%256;local a3=__floor(a/16777216)%256;local b0=b%256;local b1=__floor(b/256)%256;local b2=__floor(b/65536)%256;local b3=__floor(b/16777216)%256;return __rAL[a0*256+b0]+__rAL[a1*256+b1]*256+__rAL[a2*256+b2]*65536+__rAL[a3*256+b3]*16777216 end',
    'local __regionOr=function(a,b)if __regionNativeOps then return __u32(__regionNativeOps[3](a,b))end;if __bitlib and __bitlib.bor then return __u32(__bitlib.bor(a,b))end;return (__u32(a)+__u32(b)-__regionAnd(a,b))%4294967296 end',
    'local __regionXor3=function(a,b,c)return __regionXor(__regionXor(a,b),c)end',
    'local __regionNot=function(a)return 4294967295-__u32(a)end',
    'local __regionRotR=function(v,n)local power=2^n;local low=v%power;return __floor(v/power)+low*2^(32-n)end',
    'local __regionShiftR=function(v,n)return __floor(v/2^n)end',
    'local __regionK={};local __regionInitial={};for i=1,64 do __regionK[i]=__regionXor(__regionRoundEncoded[i],__regionRoundMask)end;for i=1,8 do __regionInitial[i]=__regionXor(__regionInitialEncoded[i],__regionRoundMask)end',
    'local function __regionU32be(v)return __char(__floor(v/16777216)%256,__floor(v/65536)%256,__floor(v/256)%256,v%256)end',
    'local function __regionSha256(message)',
    'local messageLength=#message;local bitLength=messageLength*8;local padding=(56-((messageLength+1)%64))%64;local zeros={};for i=1,padding do zeros[i]=__char(0)end',
    'local data=message..__char(128)..__concat(zeros)..__regionU32be(__floor(bitLength/4294967296))..__regionU32be(bitLength%4294967296)',
    'local state={__regionInitial[1],__regionInitial[2],__regionInitial[3],__regionInitial[4],__regionInitial[5],__regionInitial[6],__regionInitial[7],__regionInitial[8]};local schedule={}',
    'for chunkStart=1,#data,64 do',
    'for i=1,16 do local p=chunkStart+(i-1)*4;schedule[i]=__byte(data,p)*16777216+__byte(data,p+1)*65536+__byte(data,p+2)*256+__byte(data,p+3)end',
    'for i=17,64 do local x=schedule[i-15];local y=schedule[i-2];local s0=__regionXor3(__regionRotR(x,7),__regionRotR(x,18),__regionShiftR(x,3));local s1=__regionXor3(__regionRotR(y,17),__regionRotR(y,19),__regionShiftR(y,10));schedule[i]=(schedule[i-16]+s0+schedule[i-7]+s1)%4294967296 end',
    'local a,b,c,d,e,f,g,h=state[1],state[2],state[3],state[4],state[5],state[6],state[7],state[8]',
    'for i=1,64 do local s1=__regionXor3(__regionRotR(e,6),__regionRotR(e,11),__regionRotR(e,25));local choice=__regionXor(__regionAnd(e,f),__regionAnd(__regionNot(e),g));local t1=(h+s1+choice+__regionK[i]+schedule[i])%4294967296;local s0=__regionXor3(__regionRotR(a,2),__regionRotR(a,13),__regionRotR(a,22));local majority=__regionXor3(__regionAnd(a,b),__regionAnd(a,c),__regionAnd(b,c));local t2=(s0+majority)%4294967296;h=g;g=f;f=e;e=(d+t1)%4294967296;d=c;c=b;b=a;a=(t1+t2)%4294967296 end',
    'state[1]=(state[1]+a)%4294967296;state[2]=(state[2]+b)%4294967296;state[3]=(state[3]+c)%4294967296;state[4]=(state[4]+d)%4294967296;state[5]=(state[5]+e)%4294967296;state[6]=(state[6]+f)%4294967296;state[7]=(state[7]+g)%4294967296;state[8]=(state[8]+h)%4294967296',
    'end',
    'local output={};for i=1,8 do local v=state[i];output[i]=__char(__floor(v/16777216)%256,__floor(v/65536)%256,__floor(v/256)%256,v%256)end;return __concat(output)',
    'end',
    'local function __regionHmac(key,data)local inner,outer={},{};if #key>64 then key=__regionSha256(key)end;for i=1,64 do local b=__byte(key,i)or 0;inner[i]=__char(__regionXor(b,54));outer[i]=__char(__regionXor(b,92))end;return __regionSha256(__concat(outer)..__regionSha256(__concat(inner)..data))end',
    'local function __regionEqual(a,b)if #a~=#b then return false end;local diff=0;for i=1,#a do diff=__regionOr(diff,__regionXor(__byte(a,i),__byte(b,i)))end;return diff==0 end',
    'local function __verifyHmacPayloadRegions(payload)local count=__floor((#payload+__regionSize-1)/__regionSize);if count~=#__regionTags then __fail(' + encodeBootstrapLiteral('Payload region count mismatch') + ',0)end;for i=1,count do local first=(i-1)*__regionSize+1;local length=#payload-first+1;if length>__regionSize then length=__regionSize end;local chunk=__sub(payload,first,first+length-1);local signed=__regionDomain..__regionBuildId..__regionU32be(i)..__regionU32be(length)..chunk;local actual=__regionHmac(__regionKey,signed);if not __regionEqual(actual,__regionTags[i])then __fail(' + encodeBootstrapLiteral('Payload region authentication failed') + ',0)end end end',
    'if not __regionEqual(__regionHmac(' + luaByteStringLiteral(testKey) + ',' + luaQuotedStringLiteral('Hi There') + '),' + luaByteStringLiteral(testDigest) + ')then __fail(' + encodeBootstrapLiteral('Region authentication self-test failed') + ',0)end;__verifyHmacPayloadRegions(__PAYL)',
    '__regionKey=nil;__regionBuildId=nil;__regionDomain=nil;__regionTags=nil;__regionRoundEncoded=nil;__regionInitialEncoded=nil;__regionAndLut=nil;__regionRoundMask=nil;__regionK=nil;__regionInitial=nil;__regionSha256=nil;__regionHmac=nil;__regionEqual=nil;__verifyHmacPayloadRegions=nil;__regionNativeOps=nil;__rAL=nil;__regionEnsureByteLuts=nil;__regionXor=nil;__regionAnd=nil;__regionOr=nil;__regionXor3=nil;__regionNot=nil;__regionRotR=nil;__regionShiftR=nil'
  ].join(' ');
}

// 1.0.1: envelope vận chuyển mới — Base94 gộp nhóm (4 byte -> 5 ký tự) thay vì
// envelope thập phân 3 ký tự/byte. Chuỗi vận chuyển nhỏ hơn ~2.4x nên phần decode,
// ChaCha và xác thực HMAC-SHA256 theo region lúc tải đều giảm tương ứng. Cấu trúc
// lớp giữ nguyên: ChaCha20 (mật mã chính) -> mask diffusion theo vị trí ->
// ARX stream -> pack Base94 bằng bảng chữ cái xáo trộn per-build (94 ký tự in
// được, kết hợp nhiều lớp ký tự thay vì một dãy số liền mạch).
export function transportPositionMask(salt, step, mix, position) {
  const square = ((position % 251) * (position % 251)) % 256;
  return (salt + (position * step) % 256 + (square * mix) % 256) % 256;
}

export function decodePayloadBase94(text, seeds, alphabet, length, salt, step, mix) {
  if (typeof text !== 'string' || !Array.isArray(seeds) || seeds.length !== 4 ||
      typeof alphabet !== 'string' || alphabet.length !== 94) {
    throw new TypeError('Invalid transport envelope parameters.');
  }
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new TypeError('Invalid transport byte length.');
  }
  const groups = Math.ceil(length / 4);
  if (text.length !== groups * 5) {
    throw new TypeError('Transport text length mismatch.');
  }
  const digitIndex = new Map(Array.from(alphabet, (character, index) => [character, index]));
  const cipher = new Array(groups * 4).fill(0);
  for (let group = 0; group < groups; group++) {
    let value = 0;
    for (let digit = 0; digit < 5; digit++) {
      const index = digitIndex.get(text[group * 5 + digit]);
      if (index === undefined) throw new TypeError('Transport digit is outside the alphabet.');
      value = value * 94 + index;
    }
    if (value > 0xffffffff) throw new TypeError('Transport group overflow.');
    cipher[group * 4] = Math.floor(value / 16777216) % 256;
    cipher[group * 4 + 1] = Math.floor(value / 65536) % 256;
    cipher[group * 4 + 2] = Math.floor(value / 256) % 256;
    cipher[group * 4 + 3] = value % 256;
  }
  const rc = getArxConstants();
  const output = new Uint8Array(length);
  let blockIndex = -1;
  let keystream = null;
  for (let index = 0; index < length; index++) {
    const block = Math.floor(index / 16);
    if (block !== blockIndex) {
      keystream = streamBlock(seeds[0], seeds[1], seeds[2], seeds[3], block);
      blockIndex = block;
    }
    const streamed = (cipher[index] - keystream[index % 16] + 256) % 256;
    const position = (index % 65535) + 1;
    output[index] = (streamed - transportPositionMask(salt, step, mix, position) + 256) % 256;
  }
  return output;
}

export function encodePayloadBase94(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  const salt = randomInteger(0, 255);
  const step = randomInteger(1, 255);
  const mix = randomInteger(1, 255);

  const masked = new Uint8Array(input.length);
  for (let index = 0; index < input.length; index++) {
    const position = (index % 65535) + 1;
    masked[index] = (input[index] + transportPositionMask(salt, step, mix, position)) % 256;
  }

  const stream = encodeRuntimeByteStream(masked);
  const packet = {
    text: stream.encoded,
    seeds: stream.seeds,
    alphabet: stream.alphabet,
    length: stream.length,
    salt,
    step,
    mix,
    byteLength: input.length
  };

  // Tự kiểm tra phía generator: giải ngược bằng đúng cơ chế runtime sẽ dùng,
  // bắt lỗi envelope trước khi phát hành output tới người dùng.
  const roundTrip = decodePayloadBase94(packet.text, packet.seeds, packet.alphabet, packet.length, salt, step, mix);
  for (let index = 0; index < input.length; index++) {
    if (roundTrip[index] !== (input[index] & 255)) {
      throw new Error('Payload transport self-check failed before runtime generation.');
    }
  }
  return packet;
}

async function generateLuaRuntime(prototype, opcodeMaps, keys, runtimeOptions = {}) {
  const runtimeProtection = runtimeOptions.runtimeProtection !== false;
  const reportProgress = typeof runtimeOptions.onProgress === 'function' ? runtimeOptions.onProgress : () => {};
  const packed = serializePrototype(prototype, opcodeMaps, keys);
  const encryptedPacked = chacha20Xor(Uint8Array.from(packed), keys.payloadCipher.key, keys.payloadCipher.nonce, 1);
  reportProgress(70);
  const transportPayload = encodePayloadBase94(encryptedPacked);
  const encodedPayload = transportPayload.text;
  const regionAuthentication = runtimeProtection ? createPayloadRegionAuthentication(encodedPayload, keys) : null;
  reportProgress(80);
  const buildContext = BUILD_CONTEXT.getStore();
  if (!buildContext) throw new Error('VM build context is unavailable.');
  const bootstrapLiteralPool = { values: [], ids: new Map() };
  buildContext.bootstrapLiteralPool = bootstrapLiteralPool;
  try {
  const payloadFragmentCount = Math.min(16, Math.max(8, Math.ceil(encodedPayload.length / 14000)));
  const payloadFragments = splitPayloadString(encodedPayload, payloadFragmentCount);
  const payloadAssignments = payloadFragments.map((fragment, index) => `__BLOB[${index + 1}]=${luaQuotedStringLiteral(fragment)}`);
  const cacheBoxedRegisterMetadata = encryptedPacked.length <= 256 * 1024;
  const vmRegisterSetup = cacheBoxedRegisterMetadata
    ? 'local __cache=__p[17];local __boxed=__cache or {};local __scanEnabled=1-(__p[18] or 0);for __i=1,__scanEnabled*__p[2] do if __p[15][__i] then __boxed[__i]=true end end;for __ci=1,__scanEnabled*#__p[12] do local __child=__p[12][__ci];for __ui=1,#__child[5] do local __descriptor=__child[5][__ui];if __descriptor[1]==0 then __boxed[__descriptor[2]]=true end end end;__p[17]=__boxed;__p[18]=1;local __get=function(r,idx)local c=r[idx];if __boxed[idx] then return c and c[1] end;return c end;local __set=function(r,idx,v)if __boxed[idx] then local c=r[idx];if c then c[1]=v else r[idx]={v} end else r[idx]=v end end;local __r={};local __pc=1'
    : 'local __boxed={};for __i=1,__p[2] do if __p[15][__i] then __boxed[__i]=true end end;for __ci=1,#__p[12] do local __child=__p[12][__ci];for __ui=1,#__child[5] do local __descriptor=__child[5][__ui];if __descriptor[1]==0 then __boxed[__descriptor[2]]=true end end end;local __get=function(r,idx)local c=r[idx];if __boxed[idx] then return c and c[1] end;return c end;local __set=function(r,idx,v)if __boxed[idx] then local c=r[idx];if c then c[1]=v else r[idx]={v} end else r[idx]=v end end;local __r={};local __pc=1';

  const integrityHash = calculateHash(prototype, opcodeMaps, keys);
  const operandRollModulusExpr = encodeNumberExpression(keys.operandRollModulus, runtimeProtection);
  const guardModulusExpr = encodeNumberExpression(INSTRUCTION_GUARD_MODULUS, runtimeProtection);
  const guardMaximumExpr = encodeNumberExpression(INSTRUCTION_GUARD_MODULUS - 1, runtimeProtection);
  const [payloadChecksumA, payloadChecksumB] = calculatePayloadChecksum(encryptedPacked, keys);
  const { sA, sB, sC, sD } = keys.seeds;
  const { strings: canaries, values: puzzleValues } = keys.puzzles;
  const chachaKeyWords = Array.from({ length: 8 }, (_, index) => {
    const offset = index * 4;
    return (keys.payloadCipher.key[offset] |
      (keys.payloadCipher.key[offset + 1] << 8) |
      (keys.payloadCipher.key[offset + 2] << 16) |
      (keys.payloadCipher.key[offset + 3] << 24)) >>> 0;
  });
  const chachaNonceWords = Array.from({ length: 3 }, (_, index) => {
    const offset = index * 4;
    return (keys.payloadCipher.nonce[offset] |
      (keys.payloadCipher.nonce[offset + 1] << 8) |
      (keys.payloadCipher.nonce[offset + 2] << 16) |
      (keys.payloadCipher.nonce[offset + 3] << 24)) >>> 0;
  });
  const chachaLuaNumber = value => encodeNumberExpression(value, runtimeProtection);
  const chachaKeySchedule = createMaskedWordSchedule(chachaKeyWords);
  const chachaNonceSchedule = createMaskedWordSchedule(chachaNonceWords);
  const chachaSelfTestKeyWords = Array.from({ length: 8 }, (_, index) => {
    const offset = index * 4;
    return (index * 4) | ((index * 4 + 1) << 8) | ((index * 4 + 2) << 16) | ((index * 4 + 3) << 24);
  }).map(value => value >>> 0);
  const chachaSelfTestNonceWords = [0x09000000, 0x4a000000, 0];
  const chachaSelfTestOutput = Buffer.from(
    '10f1e7e4d13b5915500fdd1fa32071c4c7d1f4c733c068030422aa9ac3d46c4ed2826446079faa0914c2d705d98b02a2b5129cd1de164eb9cbd083e8a2503c4e',
    'hex'
  );
  const payloadChaChaRuntime = [
    'local __CCKM={' + chachaKeySchedule.masked.map(chachaLuaNumber).join(',') + '};local __CCKX={' + chachaKeySchedule.masks.map(chachaLuaNumber).join(',') + '};local __CCKO={' + chachaKeySchedule.order.map(chachaLuaNumber).join(',') + '};local __CCNM={' + chachaNonceSchedule.masked.map(chachaLuaNumber).join(',') + '};local __CCNX={' + chachaNonceSchedule.masks.map(chachaLuaNumber).join(',') + '};local __CCNO={' + chachaNonceSchedule.order.map(chachaLuaNumber).join(',') + '};local __CCK=nil;local __CCN=nil',
    'local __CCNIB=nil;local __CCXOR=__x32;if not (__bitlib and __bitlib.bxor) then __CCNIB={};for a=0,15 do local row={};for b=0,15 do local x,y,z,p=a,b,0,1;for q=1,4 do local u=x%2;local v=y%2;if u~=v then z=z+p end;x=__floor(x/2);y=__floor(y/2);p=p*2 end;row[b]=z end;__CCNIB[a]=row end;__CCXOR=function(a,b)a=__floor(a)%4294967296;b=__floor(b)%4294967296;if a<256 and b<256 then return __CCNIB[a%16][b%16]+16*__CCNIB[__floor(a/16)][__floor(b/16)] end;local z,p=0,1;for q=1,8 do z=z+__CCNIB[a%16][b%16]*p;a=__floor(a/16);b=__floor(b/16);p=p*16 end;return z end end',
    '__CCK={};for i=1,8 do __CCK[__CCKO[i]]=__CCXOR(__CCKM[i],__CCKX[i])end;__CCN={};for i=1,3 do __CCN[__CCNO[i]]=__CCXOR(__CCNM[i],__CCNX[i])end;__CCKM=nil;__CCKX=nil;__CCKO=nil;__CCNM=nil;__CCNX=nil;__CCNO=nil',
    'local function __CCQ(s,a,b,c,d)s[a]=(s[a]+s[b])%4294967296;s[d]=__rotl(__CCXOR(s[d],s[a]),16);s[c]=(s[c]+s[d])%4294967296;s[b]=__rotl(__CCXOR(s[b],s[c]),12);s[a]=(s[a]+s[b])%4294967296;s[d]=__rotl(__CCXOR(s[d],s[a]),8);s[c]=(s[c]+s[d])%4294967296;s[b]=__rotl(__CCXOR(s[b],s[c]),7)end',
    'local function __CCB(counter)local st={' +
      [1634760805,857760878,2036477234,1797285236].map(chachaLuaNumber).join(',') +
      ',__CCK[1],__CCK[2],__CCK[3],__CCK[4],__CCK[5],__CCK[6],__CCK[7],__CCK[8],counter,__CCN[1],__CCN[2],__CCN[3]};local w={};for i=1,16 do w[i]=st[i]end;for r=1,10 do __CCQ(w,1,5,9,13);__CCQ(w,2,6,10,14);__CCQ(w,3,7,11,15);__CCQ(w,4,8,12,16);__CCQ(w,1,6,11,16);__CCQ(w,2,7,12,13);__CCQ(w,3,8,9,14);__CCQ(w,4,5,10,15)end;local out={};for i=1,16 do local v=(w[i]+st[i])%4294967296;local p=(i-1)*4;out[p+1]=__char(v%256);out[p+2]=__char(__floor(v/256)%256);out[p+3]=__char(__floor(v/65536)%256);out[p+4]=__char(__floor(v/16777216)%256)end;return __concat(out)end',
    'local __CCSaveKey,__CCSaveNonce=__CCK,__CCN;__CCK={' + chachaSelfTestKeyWords.map(chachaLuaNumber).join(',') + '};__CCN={' + chachaSelfTestNonceWords.map(chachaLuaNumber).join(',') + '};local __CCSelfTest=__CCB(1);__CCK,__CCN=__CCSaveKey,__CCSaveNonce;__CCSaveKey=nil;__CCSaveNonce=nil;if __CCSelfTest~=' + luaByteStringLiteral(Array.from(chachaSelfTestOutput)) + ' then ' + luaErrBytes('Cipher primitive integrity failed') + ' end;__CCSelfTest=nil',
    'local function __CCX(data)local out={};local block=0;for offset=1,#data,64 do local pad=__CCB(block+1);local count=#data-offset+1;if count>64 then count=64 end;local part={};for j=1,count do part[j]=__char(__CCXOR(__byte(data,offset+j-1),__byte(pad,j)))end;out[#out+1]=__concat(part);block=block+1 end;return __concat(out)end',
    '__raw=__CCX(__raw);__CCK=nil;__CCN=nil;__CCNIB=nil;__CCXOR=nil;__CCQ=nil;__CCB=nil;__CCX=nil'
  ].join(';');

  // checksum canary (kiểm tra tính nguyên vẹn của string.byte/char)
  const canaryStr = canaries[0];
  let canSum = 0;
  for (let i = 1; i <= canaryStr.length; i++) canSum = (canSum + canaryStr.charCodeAt(i - 1) * i) % keys.puzzles.checksumModulus;

  const sealCount = 12;
  const sealOrder = Array.from({ length: sealCount }, (_, index) => index + 1);
  for (let index = sealOrder.length - 1; index > 0; index--) {
    const other = randomInteger(0, index);
    [sealOrder[index], sealOrder[other]] = [sealOrder[other], sealOrder[index]];
  }
  const sealEntries = Array.from({ length: sealCount }, () => ({
    value: randomInteger(200000, 999999),
    weight: randomInteger(17, 251)
  }));
  const sealTextPool = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789[]{}!@#$%^&*+-_=?:;,.';
  let sealText = '';
  for (let i = 0; i < sealCount; i++) sealText += sealTextPool[randomInteger(0, sealTextPool.length - 1)];
  const sealBytes = Array.from(sealText, ch => ch.charCodeAt(0));
  const sealOrderBytes = Uint8Array.from(sealOrder);
  const sealVectorBytes = Uint8Array.from(sealEntries.flatMap(entry => [
    entry.value & 255,
    (entry.value >>> 8) & 255,
    (entry.value >>> 16) & 255
  ]));
  const sealWeightBytes = Uint8Array.from(sealEntries.map(entry => entry.weight));
  const sealTextBytes = Uint8Array.from(sealBytes);

  const dispatchOpcodeValues = [
    ...Object.values(opcodeMaps.OPAL),
    ...Object.values(opcodeMaps.ONYX)
  ];
  if (new Set(dispatchOpcodeValues).size !== dispatchOpcodeValues.length ||
      dispatchOpcodeValues.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    throw new RangeError('Dispatch opcode map must contain unique byte values.');
  }
  const dispatchRoundKeys = Array.from({ length: 16 }, () => randomInteger(0, 15));
  const encodeDispatchOpcode = opcode => feistelDispatchByte(opcode, dispatchRoundKeys);
  const dispatchIdMap = new Map(dispatchOpcodeValues.map(opcode => [opcode, encodeDispatchOpcode(opcode)]));
  const sealRotation = randomInteger(7, 241);
  const sealSalt = randomInteger(1000, 50000);
  const sealModulus = randomInteger(1000003, 2000000000);
  let sealNumberMix = sealSalt;
  let sealCharacterMix = 0;
  for (let index = 0; index < sealCount; index++) {
    const slot = sealOrder[index];
    const entry = sealEntries[slot - 1];
    sealNumberMix += entry.value * entry.weight;
    sealCharacterMix = (sealCharacterMix + sealBytes[index] * entry.weight + (index + 1) * sealRotation) % sealModulus;
  }
  const sealKeyMix = (keys.firstKey * 113 + keys.secondKey * 127 + keys.bytecodeKey * 139 + keys.operandKey * 151) % sealModulus;
  const sealExpected = ((sealNumberMix % sealModulus) + sealCharacterMix + sealKeyMix) % sealModulus;
  const sealMathSlotSet = new Set();
  const createSealMathSlot = () => {
    let value;
    do { value = randomInteger(12000, 0x7fffffff); } while (sealMathSlotSet.has(value));
    sealMathSlotSet.add(value);
    return value;
  };
  const sealMathSlots = {
    addProduct: createSealMathSlot(),
    sumProductAddMod: createSealMathSlot(),
    weightedFourMod: createSealMathSlot(),
    sumThreeMod: createSealMathSlot()
  };
  const sealMathName = '__' + Array.from({ length: 9 }, () =>
    'abcdefghijklmnopqrstuvwxyz'[randomInteger(0, 25)]
  ).join('');
  const sealMathEntries = [
    '[' + encodeOpaqueInteger(sealMathSlots.addProduct) + ']=function(a,b,c)return a+b*c end',
    '[' + encodeOpaqueInteger(sealMathSlots.sumProductAddMod) + ']=function(a,b,c,d,e,f)return (a+b*c+d*e)%f end',
    '[' + encodeOpaqueInteger(sealMathSlots.weightedFourMod) + ']=function(a,b,c,d,m)return (a*113+b*127+c*139+d*151)%m end',
    '[' + encodeOpaqueInteger(sealMathSlots.sumThreeMod) + ']=function(a,b,c,m)return (a+b+c)%m end'
  ];
  const sealMathDecoySlots = new Set(sealMathSlotSet);
  for (const body of [
    'function(...)return nil end',
    'function(a,b)return a end',
    'function(a,b,c)return b end'
  ]) {
    let slot;
    do { slot = randomInteger(12000, 0x7fffffff); } while (sealMathDecoySlots.has(slot));
    sealMathDecoySlots.add(slot);
    sealMathEntries.push('[' + encodeOpaqueInteger(slot) + ']=' + body);
  }
  for (let index = sealMathEntries.length - 1; index > 0; index--) {
    const other = randomInteger(0, index);
    [sealMathEntries[index], sealMathEntries[other]] = [sealMathEntries[other], sealMathEntries[index]];
  }
  const sealMathRuntime = 'local ' + sealMathName + '={' + sealMathEntries.join(',') + '};';
  const sealRuntimeSlotValues = new Set();
  const createSealRuntimeSlot = () => {
    let slot;
    do { slot = randomInteger(160, 255); } while (sealRuntimeSlotValues.has(slot));
    sealRuntimeSlotValues.add(slot);
    return slot;
  };
  const sealRuntimeSlots = {
    char: createSealRuntimeSlot(),
    byte: createSealRuntimeSlot(),
    concat: createSealRuntimeSlot()
  };
  const sealPrefix = [
    'local __SEAL_GETENV=getfenv;local __SEAL_ENV=(__SEAL_GETENV and __SEAL_GETENV(1)) or _ENV or _G;local __sealString=(__SEAL_ENV' + luaFragmentedKey('string') + ');local __sealTable=(__SEAL_ENV' + luaFragmentedKey('table') + ');local __sealRuntimePool={};__sealRuntimePool[' + encodeOpaqueInteger(sealRuntimeSlots.char) + ']=__sealString' + luaFragmentedKey('char') + ';__sealRuntimePool[' + encodeOpaqueInteger(sealRuntimeSlots.byte) + ']=__sealString' + luaFragmentedKey('byte') + ';__sealRuntimePool[' + encodeOpaqueInteger(sealRuntimeSlots.concat) + ']=__sealTable' + luaFragmentedKey('concat') + ';local function __sealDecodeBytes(__s,__seed,__step)local __out={};local __char=__sealRuntimePool[' + encodeOpaqueInteger(sealRuntimeSlots.char) + '];local __byte=__sealRuntimePool[' + encodeOpaqueInteger(sealRuntimeSlots.byte) + '];for __i=1,#__s do __out[__i]=__char((__byte(__s,__i)-__seed-__i*__step)%256)end;return __sealRuntimePool[' + encodeOpaqueInteger(sealRuntimeSlots.concat) + '](__out)end',
    'local __sealOrder,__sealVector,__sealWeights,__sealText,__sealBase',
    'local __sealOrderBytes=' + luaMaskedByteString(sealOrderBytes, sealRuntimeSlots),
    'local __sealVectorBytes=' + luaMaskedByteString(sealVectorBytes, sealRuntimeSlots),
    'local __sealWeightBytes=' + luaMaskedByteString(sealWeightBytes, sealRuntimeSlots),
    'local __sealTextBytes=' + luaMaskedByteString(sealTextBytes, sealRuntimeSlots),
    'local __sealSalt=' + encodeOpaqueInteger(sealSalt)
  ].join(';');
  const sealDecodeRuntime = [
    'local function __sealDecode(__s,__n,__w)local __r={};for __i=1,__n do local __v=0;for __j=__w-1,0,-1 do __v=__v*256+__byte(__s,(__i-1)*__w+__j+1) end;__r[__i]=__v end;return __r end',
    '__sealOrder=__sealDecode(__sealOrderBytes,' + encodeOpaqueInteger(sealCount) + ',1)',
    '__sealVector=__sealDecode(__sealVectorBytes,' + encodeOpaqueInteger(sealCount) + ',3)',
    '__sealWeights=__sealDecode(__sealWeightBytes,' + encodeOpaqueInteger(sealCount) + ',1)',
    '__sealText=__sealTextBytes;__sealBase=__sealSalt',
    '__sealOrderBytes=nil;__sealVectorBytes=nil;__sealWeightBytes=nil;__sealTextBytes=nil;__sealSalt=nil;__sealRuntimePool=nil;__sealDecodeBytes=nil'
  ].join(';');

  const chainsOPAL = buildDispatchBodies(prototype.maxRegister, keys.buckets.OPAL, opcodeMaps.OPAL, keys.flowGuard.modulus, dispatchIdMap);
  const chainsONYX = buildDispatchBodies(prototype.maxRegister, keys.buckets.ONYX, opcodeMaps.ONYX, keys.flowGuard.modulus, dispatchIdMap);
  const routeRecords = [];
  for (const [name, num] of Object.entries(opcodeMaps.OPAL)) routeRecords.push([dispatchIdMap.get(num), keys.buckets.OPAL[name]]);
  for (const [name, num] of Object.entries(opcodeMaps.ONYX)) routeRecords.push([dispatchIdMap.get(num), keys.buckets.ONYX[name]]);
  for (let i = routeRecords.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [routeRecords[i], routeRecords[j]] = [routeRecords[j], routeRecords[i]];
  }
  const routeBytesEncoded = luaByteStringLiteral(Uint8Array.from(routeRecords.flat()));
  const validOpsValues = [...Object.values(opcodeMaps.OPAL), ...Object.values(opcodeMaps.ONYX)];
  for (let i = validOpsValues.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [validOpsValues[i], validOpsValues[j]] = [validOpsValues[j], validOpsValues[i]];
  }
  const validOpsEncoded = luaByteStringLiteral(Uint8Array.from(validOpsValues));
  const fieldIndex = { a: 1, b: 2, c: 3, d: 4 };
  const registerFieldRecords = [];
  for (const map of [opcodeMaps.OPAL, opcodeMaps.ONYX]) {
    for (const [name, fields] of Object.entries(OP_FIELD_MAP)) registerFieldRecords.push([map[name], fields.map(field => fieldIndex[field])]);
  }
  for (let i = registerFieldRecords.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [registerFieldRecords[i], registerFieldRecords[j]] = [registerFieldRecords[j], registerFieldRecords[i]];
  }
  const registerFieldBytes = [];
  for (const [opcode, fields] of registerFieldRecords) registerFieldBytes.push(opcode, fields.length, ...fields);
  const registerFieldsEncoded = luaByteStringLiteral(Uint8Array.from(registerFieldBytes));
  const opalMapEncoded = luaByteStringLiteral(Uint8Array.from(VM_OPCODE_NAMES.map(name => opcodeMaps.OPAL[name])));
  const onyxMapEncoded = luaByteStringLiteral(Uint8Array.from(VM_OPCODE_NAMES.map(name => opcodeMaps.ONYX[name])));
  const opcodeSlot = Object.fromEntries(VM_OPCODE_NAMES.map((name, index) => [name, index + 1]));



  let runtimeAlphabetMultiplier;
  do { runtimeAlphabetMultiplier = randomInteger(1, 25); }
  while (runtimeAlphabetMultiplier % 2 === 0 || runtimeAlphabetMultiplier === 13);
  const runtimeAlphabetOffset = randomInteger(0, 25);
  const runtimeAlphabetChars = Array.from({ length: 26 }, (_, i) =>
    String.fromCharCode(97 + ((i * runtimeAlphabetMultiplier + runtimeAlphabetOffset) % 26))
  );
  const runtimeAlphabet = runtimeAlphabetChars.join('');
  const runtimeAlphabetShift = randomInteger(1, 255);
  const runtimeAlphabetStep = randomInteger(17, 113);
  const runtimeAlphabetEncoded = runtimeAlphabetChars.map((ch, index) => (ch.charCodeAt(0) + runtimeAlphabetShift + ((index + 1) * runtimeAlphabetStep)) % 256);
  const runtimeAlphabetIndex = new Map(runtimeAlphabetChars.map((ch, i) => [ch, i + 1]));
  const runtimeName = value => '__K({' + Array.from(value, ch => {
    const index = runtimeAlphabetIndex.get(ch);
    if (!index) throw new Error('Runtime key alphabet mismatch.');
    return index;
  }).join(',') + '})';

  const seedValue = (keys.bytecodeKey * 257 + keys.operandKey * 17 + keys.payloadFirstKey * 31 + keys.payloadSecondKey) % keys.integrity.payloadModulusA;
  const seedExpr = encodeNumberExpression(seedValue, runtimeProtection);
  const ph2Seed = (keys.firstKey * 4099 + keys.secondKey * 131 + keys.operandKey * 17 + keys.flowKeyA) % keys.integrity.payloadModulusB;
  const ph2Expr = encodeNumberExpression(ph2Seed, runtimeProtection);

  const u32Name = '__wordRange' + randomInteger(10000, 99999);
  const u32FloatName = '__wordFloat' + randomInteger(10000, 99999);
  const u32MaxName = '__wordMask' + randomInteger(10000, 99999);
  const u32MaxFloatName = '__wordFloatMask' + randomInteger(10000, 99999);
  const symbolAlphabetPool = Array.from('!#$%&()*+,-./:;<=>?@[]^_{}~');
  for (let i = symbolAlphabetPool.length - 1; i > 0; i--) { const j = randomInteger(0, i); [symbolAlphabetPool[i], symbolAlphabetPool[j]] = [symbolAlphabetPool[j], symbolAlphabetPool[i]]; }
  const symbolAlphabetChars = symbolAlphabetPool.slice(0, 16);
  const symbolAlphabet = symbolAlphabetChars.join('');
  const symbolSalt = randomInteger(1, 255);
  const symbolStep = randomInteger(7, 127);
  const wordTextPacket = ['4294967296', '4294967296.0', '4294967295', '4294967295.0'].join('|');
  const symbolPacket = Array.from(new TextEncoder().encode(wordTextPacket), (value, index) => { const mixed = (value + symbolSalt + (index + 1) * symbolStep) % 256; return symbolAlphabet[(mixed >>> 4) & 15] + symbolAlphabet[mixed & 15]; }).join('');
  const bootstrapWordPrelude = 'local __wdAlpha=' + luaQuotedStringLiteral(symbolAlphabet) + ';local __wdPacket=' + luaQuotedStringLiteral(symbolPacket) + ';local __wdSalt=' + encodeOpaqueInteger(symbolSalt) + ';local __wdStep=' + encodeOpaqueInteger(symbolStep) + ';local __wdIndex={};for __wdI=1,#__wdAlpha do __wdIndex[__B(__wdAlpha,__wdI)]=__wdI-1 end;local __wdText="";for __wdI=1,#__wdPacket,2 do local __wdHi=__wdIndex[__B(__wdPacket,__wdI)];local __wdLo=__wdIndex[__B(__wdPacket,__wdI+1)];if __wdHi==nil or __wdLo==nil then return nil end;local __wdValue=(__wdHi*16+__wdLo-__wdSalt-((__wdI+1)/2)*__wdStep)%256;__wdText=__wdText..__C(__wdValue) end;local __wdParts={};local __wdStart=1;for __wdI=1,#__wdText+1 do if __wdI>#__wdText or __B(__wdText,__wdI)==124 then __wdParts[#__wdParts+1]=__NUM(__SUB(__wdText,__wdStart,__wdI-1));__wdStart=__wdI+1 end end;local ' + u32Name + ',' + u32FloatName + ',' + u32MaxName + ',' + u32MaxFloatName + '=__wdParts[1],__wdParts[2],__wdParts[3],__wdParts[4];if not ' + u32Name + ' or not ' + u32FloatName + ' or not ' + u32MaxName + ' or not ' + u32MaxFloatName + ' then return nil end;__wdAlpha=nil;__wdPacket=nil;__wdIndex=nil;__wdText=nil;__wdParts=nil';

  const layer0 = [
    // Bootstrap chỉ tiếp tục khi lấy được environment hợp lệ; không tự tạo bảng _G rỗng.
    'local __OUTER=function(__BOOT,...) if not __BOOT then return end;local __byte,__char,__sub,__getfenv,__loadstring,__load,__error,__typer,__tonumber,__TAB,__concat,__select,__pairs,__next,__getmeta,__unpack,__to=__BOOT[1],__BOOT[2],__BOOT[3],__BOOT[4],__BOOT[5],__BOOT[6],__BOOT[7],__BOOT[8],__BOOT[9],__BOOT[10],__BOOT[11],__BOOT[12],__BOOT[13],__BOOT[14],__BOOT[15],__BOOT[16],__BOOT[17];local ' + u32Name + ',' + u32FloatName + ',' + u32MaxName + ',' + u32MaxFloatName + '=__BOOT[18],__BOOT[19],__BOOT[20],__BOOT[21];local __XOR=__BOOT[22];__BOOT=nil;' + sealDecodeRuntime,
    `local __BDEC=function(s,a,b,c,d,n,f,r1,r2,r3,r4)local __floor=function(v)return v-(v%1) end;local __BITS=32;local __xor=__XOR;local function __rot(x,k)local p=2^(__BITS-k);local h=__floor(x/p);local l=x%p;return (l*2^k+h)%4294967296 end;local function __stream(i)local w0,w1,w2,w3=a,b,(c+i*65579)%4294967296,d;w0=(w0+w1+r1)%4294967296;w3=__rot(__xor(w3,w0),16);w2=(w2+w3+r2)%4294967296;w1=__rot(__xor(w1,w2),12);w0=(w0+w1+r3)%4294967296;w3=__rot(__xor(w3,w0),16);w2=(w2+w3+r4)%4294967296;w1=__rot(__xor(w1,w2),12);return {w0%256,__floor(w0/256)%256,__floor(w0/65536)%256,__floor(w0/16777216)%256,w1%256,__floor(w1/256)%256,__floor(w1/65536)%256,__floor(w1/16777216)%256,w2%256,__floor(w2/256)%256,__floor(w2/65536)%256,__floor(w2/16777216)%256,w3%256,__floor(w3/256)%256,__floor(w3/65536)%256,__floor(w3/16777216)%256}end;local __index={};for z=1,#f do __index[__byte(f,z)]=z-1 end;local __groups=__floor((n+3)/4);if #f~=94 or #s~=__groups*5 then __error(${luaQuotedStringLiteral(getBootstrapErrorCodes().E1)},0) end;local __cipher={};for g=0,__groups-1 do local v=0;for z=1,5 do local digit=__index[__byte(s,g*5+z)];if digit==nil then __error(${luaQuotedStringLiteral(getBootstrapErrorCodes().E2)},0) end;v=v*94+digit end;if v>4294967295 then __error(${luaQuotedStringLiteral(getBootstrapErrorCodes().E3)},0) end;local p=g*4;__cipher[p+1]=__floor(v/16777216)%256;__cipher[p+2]=__floor(v/65536)%256;__cipher[p+3]=__floor(v/256)%256;__cipher[p+4]=v%256 end;local __parts={};local __chunk={};local __chunkCount=0;local __cache=-1;local __ks;for p=0,n-1 do local block=__floor(p/16);if block~=__cache then __ks=__stream(block);__cache=block end;local value=(__cipher[p+1]-__ks[p%16+1])%256;__chunkCount=__chunkCount+1;__chunk[__chunkCount]=__char(value);if __chunkCount>=1024 then __parts[#__parts+1]=__TAB.concat(__chunk);__chunk={};__chunkCount=0 end end;if __chunkCount>0 then __parts[#__parts+1]=__TAB.concat(__chunk) end;return __TAB.concat(__parts) end`,
    `local __GETFENV=__getfenv;local __G=nil;if __GETFENV then __G=__GETFENV(1) end;if not __G then __G=_ENV or _G end;if not __G then local __EVAL=__loadstring or __load;if __EVAL then local __f=__EVAL(${encodeBootstrapLiteral('return _ENV or _G')});if __f then __G=__f() end end end;if not __G or __typer(__G)~='table' then return end`,
    'local __BLOB={}',
    `local __cA=${luaByteStringLiteral(canaries[0])}`,
    `local __cB=${luaByteStringLiteral(canaries[1])}`,
    `local __cC=${luaByteStringLiteral(canaries[2])}`,
    `local __cD=${luaByteStringLiteral(canaries[3])}`,
    `local __sA=${encodeNumberExpression(puzzleValues[0], runtimeProtection)}`,
    `local __sB=${encodeNumberExpression(puzzleValues[1], runtimeProtection)}`,
    `local __sC=${encodeNumberExpression(puzzleValues[2], runtimeProtection)}`,
    `local __sD=${encodeNumberExpression(puzzleValues[3], runtimeProtection)}`,
    `local __KM=${luaByteStringLiteral(keys.capsule)}`,
    'local __MIDDLE=function(...)'
  ];
  const blobDeclIndex = layer0.indexOf('local __BLOB={}');
  for (const assignment of payloadAssignments.filter((_, index) => index % 3 === 0)) {
    // FIX: chỉ chèn payload fragment SAU khi __BLOB đã khai báo (tránh dùng global nil)
    layer0.splice(randomInteger(blobDeclIndex + 1, layer0.length - 1), 0, assignment);
  }

  const layer1 = [
    'local __floor=function(v)v=__tonumber(v) or 0;return v-(v%1) end',
    'local __max=function(a,b)if a>b then return a else return b end end',
    `local __bitlib=__G[${luaEncodedIdentifierLiteral('bit32')}] or __G[${luaEncodedIdentifierLiteral('bit')}]`,
    'local __u32=function(v)return __floor(v)%4294967296 end',
    'local __fb=function(mode,a,b)a=__u32(a);b=__u32(b);local r,p=0,1;for i=1,32 do local x=a%2;local y=b%2;local z;if mode==1 then z=x~=y elseif mode==2 then z=x==1 and y==1 else z=x==1 or y==1 end;if z then r=r+p end;a=__floor(a/2);b=__floor(b/2);p=p*2 end;return r end',
    'local __bxor=__bitlib and __bitlib.bxor;local __bandf=__bitlib and __bitlib.band;local __borf=__bitlib and __bitlib.bor;local __lshift=__bitlib and __bitlib.lshift;local __rshift=__bitlib and __bitlib.rshift',
    'local __x32=function(a,b)if __bxor then return __u32(__bxor(__u32(a),__u32(b))) end;return __fb(1,a,b) end',
    `local __RASH=${encodeNumberExpression(runtimeAlphabetShift, runtimeProtection)};local __RAST=${encodeNumberExpression(runtimeAlphabetStep, runtimeProtection)};local __AE=${luaByteStringLiteral(Uint8Array.from(runtimeAlphabetEncoded))};local __AC={};for __i=1,#__AE do __AC[__i]=__char((__byte(__AE,__i)-__RASH-__i*__RAST)%256) end;local __ALPHA=__concat(__AC);__AE=nil;__AC=nil;__RASH=nil;__RAST=nil`,
    'local __K=function(t)local z={}for i=1,#t do z[i]=__sub(__ALPHA,t[i],t[i])end return __concat(z) end',
    'local __fail=__error',
    'local __band=function(a,b)if __bandf then return __u32(__bandf(__u32(a),__u32(b))) end;return __fb(2,a,b) end',
    'local __bor=function(a,b)if __borf then return __u32(__borf(__u32(a),__u32(b))) end;return __fb(3,a,b) end',
    'local __bitnot=function(a)return -(__floor(__tonumber(a) or 0)+1) end',
     'local __idiv=function(a,b)if b==0 then __fail("attempt to divide by zero",0)end;return __floor(a/b)end',
    'local __POW={}do local p=1.0 for i=1,33 do __POW[i]=p;p=p*2.0 end end',
    `local __shf=function(a,b,left)local n=__floor(__tonumber(b) or 0);local v=__u32(a);if n<0 then n=-n;left=not left end;if n>=${encodeNumberExpression(32, runtimeProtection)} then return 0 end;if left and __lshift then return __u32(__lshift(v,n)) elseif not left and __rshift then return __u32(__rshift(v,n)) end;if left then for i=1,n do v=(v*2.0)%4294967296 end else for i=1,n do v=__floor(v/2) end end;return v end`,
    'local __shl=function(a,b)return __shf(a,b,true) end',
    'local __shr=function(a,b)return __shf(a,b,false) end',
    'local __rotl=function(v,n)n=n%32;v=__u32(v);if n==0 then return v end;local p=__POW[33-n];local hi=__floor(v/p);local lo=v-hi*p;return lo*__POW[n+1]+hi end',
    'local __half=function(w0,w1,w2,w3,rc1,rc2)w0=(w0+w1+rc1)%4294967296.0;w3=__rotl(__x32(w3,w0),16);w2=(w2+w3+rc2)%4294967296.0;w1=__rotl(__x32(w1,w2),12);return w0,w1,w2,w3 end',
    // canary: kiểm tra tính nguyên vẹn của string.byte trước khi giải mật
    `local __cs=0;for __i=1,#__cA do __cs=(__cs+__byte(__cA,__i)*__i)%${encodeNumberExpression(keys.puzzles.checksumModulus, runtimeProtection)} end;if __cs~=${encodeNumberExpression(canSum, runtimeProtection)} then ${luaErrBytes('Canary mismatch')} end;local __roundTrip=__char(__byte(__cB,1,#__cB));if __roundTrip~=__cB or #__sub(__cB,2,#__cB-1)~=(#__cB-2) then ${luaErrBytes('Primitive integrity mismatch')} end`,
    'local __KC={}for __i=1,9 do __KC[__i]=__byte(__KM,__i) end',
    `local __capm=function(idx)local w0,w1,w2,w3=__half(__sA*1.0,__sB*1.0,(__sC+idx*1.0)%4294967296.0,__sD*1.0,${encodeNumberExpression(getArxConstants().A1, runtimeProtection)},${encodeNumberExpression(getArxConstants().A2, runtimeProtection)});w0,w1,w2,w3=__half(w0,w1,(w2+idx*1.0)%4294967296.0,w3,${encodeNumberExpression(getArxConstants().B1, runtimeProtection)},${encodeNumberExpression(getArxConstants().B2, runtimeProtection)});return __floor(w0+__floor(w1)*3.0+__floor(w2)*5.0+__floor(w3)*7.0)%256 end`,
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => `local __K${i}=__x32(__KC[${i}],__capm(${i}))`),
    '__KC=nil;__KM=nil;__capm=nil',
    // debug removed,
    'local __INNER=function(...)'
  ];
  const flowGuardSetup = 'local __FG={' + keys.flowGuard.table.map(value => encodeNumberExpression(value, runtimeProtection)).join(',') + '}';
  const integritySetup = 'local __IP={' + Object.values(keys.integrity).map(value => encodeNumberExpression(value, runtimeProtection)).join(',') + '}';
  layer1.splice(layer1.length - 1, 0, sealMathRuntime, flowGuardSetup, integritySetup);
  const flowGuardSlots = keys.flowGuard.slots;
  // 1.0.1: biểu thức flow-guard tham chiếu các slot __FG đã hoist thành local
  // (__fg0..__fg8, được gắn trong __selfGuard) — bỏ 9 lần tra bảng mỗi lệnh.
  const flowGuardRuntimeExpression = (opcode, a, b, c, d, position) =>
    '((' + opcode + '*__fg0+(' + a + '%__fg8)*__fg1+(' + b + '%__fg8)*__fg2+(' + c + '%__fg8)*__fg3+(' + d + '%__fg8)*__fg4+(' + position + '%__fg8)*__fg5+__K8*__fg6+__K9*__fg7)%__fg8)';
  for (const assignment of payloadAssignments.filter((_, index) => index % 3 === 1)) {
    layer1.splice(randomInteger(8, layer1.length - 1), 0, assignment);
  }

  const layer2 = [
    '__K=nil;__ALPHA=nil;__AE=nil;__AC=nil',
    `for __sealFrontIndex=1,${encodeOpaqueInteger(sealCount)} do local __sealSlot=__sealOrder[__sealFrontIndex];__sealBase=${sealMathName}[${encodeOpaqueInteger(sealMathSlots.addProduct)}](__sealBase,__sealVector[__sealSlot],__sealWeights[__sealSlot]) end`,
    `local __typeTable=${luaEncodedIdentifierLiteral('table')};local type=__typer`,
    'local __pack=function(...)return {["n"]=__select(\'#\',...),...} end',
    'local __VARARG_TAG={}',
    'local __env=__G',
    `if type(__G)~=__typeTable then ${luaErrBytes('Global env error')} end`,
    'local __guardMod=' + guardModulusExpr + ';local __guardMax=' + guardMaximumExpr + ';local __mixMod=' + operandRollModulusExpr,
    'local __dispatchKeys=' + luaByteStringLiteral(Uint8Array.from(dispatchRoundKeys)) + ';local __permuteDispatch=function(v)local l=__floor(v/16)%16;local r=v%16;for i=1,8 do local a=__byte(__dispatchKeys,(i-1)*2+1);local b=__byte(__dispatchKeys,(i-1)*2+2);local f=(r*r+a*r+b+i*3)%16;local nextL=r;local nextR=__x32(l,f);l=nextL;r=nextR end;return l*16+r end',
    'local __maskByte=function(ci,bi)local ci0=ci%__mixMod;local bi0=bi%__mixMod;local ci1=__floor(ci/__mixMod)%__mixMod;local bi1=__floor(bi/__mixMod)%__mixMod;local h=(__K1*4099.0+__K2*131.0+__K3*17.0+__K4*7.0+ci0*65599.0+bi0*131071.0+ci1*17.0+bi1*31.0)%__guardMod;h=(h*257.0+(ci0*bi0)%__mixMod+__K7*257.0+__K8*521.0+__K9*1031.0)%__guardMod;h=(h*257.0+(ci0*ci0+bi0*bi0+ci1*bi1)%__mixMod+__K3*17.0+__K4*7.0)%__guardMod;return __floor(h%256.0) end',
    'local __decode=function(chunks,ci)local o={};local bi=0;for pi=1,#chunks do local pt=chunks[pi];for j=1,#pt do bi=bi+1;local b=__byte(pt,j);o[#o+1]=__char(__x32(b,__maskByte(ci,bi))) end end;local value=__concat(o);for i=#o,1,-1 do o[i]=nil end;return value end',
    'local function __get(r,idx)local c=r[idx];if c then return c[1] end;return nil end',
    'local function __set(r,idx,v)local c=r[idx];if c then c[1]=v else r[idx]={v} end end',
    'local function __read(p,idx)local it=p[11][idx];if not it then return nil end;local k=it[1];if k==4 then return it[2] end;if k==1 then local v=__decode(it[2],idx);it[1]=4;it[2]=v;return v elseif k==2 or k==3 then return it[2] end;return nil end',
    ...payloadAssignments.filter((_, index) => index % 3 === 2),
    'local __PAYL=__concat(__BLOB);__BLOB=nil',
    `local __payloadSalt=${encodeNumberExpression(transportPayload.salt, runtimeProtection)};local __payloadStep=${encodeNumberExpression(transportPayload.step, runtimeProtection)};local __payloadMix=${encodeNumberExpression(transportPayload.mix, runtimeProtection)};local __payloadByteLength=${transportPayload.byteLength}`,
    'local __ph1=' + seedExpr + ';local __ph2=' + ph2Expr,
    // 1.0.1: giải envelope Base94 bằng decoder ARX đã kiểm chứng (__BDEC từ layer0),
    // rồi một lượt duy nhất gỡ mask diffusion theo vị trí + gộp luôn 2 checksum.
    `local __CT=__BDEC(__PAYL,${transportPayload.seeds.join(',')},${transportPayload.length},${luaQuotedStringLiteral(transportPayload.alphabet)},${getArxConstants().A1},${getArxConstants().A2},${getArxConstants().B1},${getArxConstants().B2});__PAYL=nil`,
    'local __dec={};local __pi=0',
    `for __i=1,#__CT do local __pos=((__i-1)%65535)+1;local __sq=(__pos%251)*(__pos%251)%256;local __plain=(__byte(__CT,__i)-(__payloadSalt+(__pos*__payloadStep)%256+(__sq*__payloadMix)%256))%256;__pi=__i;__dec[__pi]=__char(__plain);__ph1=(__ph1*__IP[4]+__plain+__K1+((__pi%251)*__K2))%__IP[2];__ph2=(__ph2*__IP[5]+(__plain+1.0)*((__pi%__IP[6])+1.0)+__K9+((__pi%251)*__K6))%__IP[3] end`,
    `if __pi~=${transportPayload.byteLength} or #__CT~=__payloadByteLength then ${luaErrBytes('Transport payload size mismatch')} end`,
    'local __raw=__concat(__dec);local __cur=1;__dec=nil;__CT=nil;__payloadSalt=nil;__payloadStep=nil;__payloadMix=nil;__payloadByteLength=nil',
    payloadChaChaRuntime,
    `local function __rv()local v=0;local s=1;while true do local b=__byte(__raw,__cur);if not b then ${luaErrBytes('Truncated payload')} end;__cur=__cur+1;v=v+(b%128)*s;if b<${encodeNumberExpression(128, runtimeProtection)} then return v end;s=s*${encodeNumberExpression(128, runtimeProtection)};if s>${encodeNumberExpression(9007199254740992, runtimeProtection)} then ${luaErrBytes('Invalid integer')} end end end`,
    `local function __rb()local n=__rv();if n>#__raw-__cur+1 then ${luaErrBytes('Truncated payload')} end;local v=__sub(__raw,__cur,__cur+n-1);__cur=__cur+n;return v end`,
    'local function __rp()',
    'local p={__rv(),__rv(),__rv(),__rv()~=0,{},{},{},{},{},{},{},{},{},{},{}};p[16]={}',
    `local uc=__rv();if uc>${encodeNumberExpression(65535, runtimeProtection)} then ${luaErrBytes('Invalid upvalue count')} end`,
    'for i=1,uc do p[5][i]={__rv(),__rv()} end',
    `local fr=__rv();if fr>${encodeNumberExpression(65535, runtimeProtection)} then ${luaErrBytes('Invalid fresh register')} end`,
    'for i=1,fr do p[15][__rv()]=true end',
    `p[14]=__rv();if p[14]~=1 and p[14]~=2 then ${luaErrBytes('Invalid VM family')} end`,
    `local ic=__rv();if ic>${encodeNumberExpression(1000000, runtimeProtection)} then ${luaErrBytes('Invalid instruction count')} end`,
    'for j=1,4 do p[16][j]=__rv() end;local __layoutSeen={};for j=1,4 do local slot=p[16][j];if slot<1 or slot>4 or __layoutSeen[slot] then '+luaErrBytes('Invalid operand layout')+' end;__layoutSeen[slot]=true end',
    'p[19]=__rv();if p[19]<1 then '+luaErrBytes('Invalid guard seed')+' end;p[20]=__rv();if p[20]<1 or p[20]>65535 then '+luaErrBytes('Invalid opcode salt')+' end',
    'local __layoutMix=(p[16][1]*17+p[16][2]*31+p[16][3]*47+p[16][4]*61+p[3]*3+p[14]*11+(p[20]%256)*17+__floor(p[20]/256)*31)%256',
    `local __oroll=(__K7*29+__K4*17+__K8*13+p[2]*7+p[1]*19+p[3]*3+p[14]*11+__layoutMix)%${operandRollModulusExpr}`,
    `for i=1,ic do local storedGuard=__rv();p[13][i]=storedGuard;local op=__rv();p[6][i]=op;for lane=0,3 do local ev=__rv();local logical=p[16][lane+1];local mask=__x32(__K3,((i*37+__K4+(lane+1)*53+i*lane*7+(__oroll%256))%256));p[6+logical][i]=__x32(ev,mask);__oroll=(__oroll*131+(ev%256)+op*17+(storedGuard%${operandRollModulusExpr})+(lane+1)*19+i)%${operandRollModulusExpr} end end`,
    `local cc=__rv();if cc>${encodeNumberExpression(1000000, runtimeProtection)} then ${luaErrBytes('Invalid constant count')} end`,
    'for i=1,cc do local k=__rv()',
    'if k==1 then local nc=__rv();local chs={}for z=1,nc do chs[z]=__rb() end;p[11][i]={1,chs}',
    `elseif k==2 then local nb=__rb();local numericText=__decode({nb},i);local num=__tonumber(numericText);if num==nil then ${luaErrBytes('Invalid number')} end;p[11][i]={2,num,numericText}`,
    'elseif k==3 then local bv=__rv();p[11][i]={3,__x32(bv,__maskByte(i,1))~=0}',
    'elseif k==0 then p[11][i]={0}',
    `else ${luaErrBytes('Invalid constant type')} end end`,
    `local fc=__rv();if fc>${encodeNumberExpression(65535, runtimeProtection)} then ${luaErrBytes('Invalid function count')} end`,
    'for i=1,fc do p[12][i]=__rp() end',
    'return p end',
    'local __PROGRAM=__rp()',
    `if __cur<=#__raw then ${luaErrBytes('Trailing data')} end`,
    'local function __hash(p,h)local m=__IP[1];local function add(v)h=(h*33.0+((v%m)+m)%m)%m end;add(p[1]);add(p[2]);add(p[3]);add(p[4] and 1 or 0);add(p[14]);for i=1,#__FG do add(__FG[i]) end;for i=1,#__IP do add(__IP[i]) end;add(__mixMod);for i=1,4 do add(p[16][i]) end;add(p[19]);add(p[20]);for i=1,#p[5] do add(p[5][i][1]);add(p[5][i][2]) end;local fr=0;for reg=1,p[2] do if p[15][reg] then fr=fr+1 end end;add(fr);for reg=1,p[2] do if p[15][reg] then add(reg) end end;for i=1,#p[6] do add(p[13][i]);local v6=p[6][i];h=(h*33.0+((v6%m)+m)%m)%m;local v7=p[7][i];h=(h*33.0+((v7%m)+m)%m)%m;local v8=p[8][i];h=(h*33.0+((v8%m)+m)%m)%m;local v9=p[9][i];h=(h*33.0+((v9%m)+m)%m)%m;local v10=p[10][i];h=(h*33.0+((v10%m)+m)%m)%m end;for i=1,#p[11] do local it=p[11][i];add(it[1]);if it[1]==1 then for pc2=1,#it[2] do local pt=it[2][pc2];for bi=1,#pt do add(__byte(pt,bi)) end end elseif it[1]==2 then for bi=1,#it[3] do add(__byte(it[3],bi)) end elseif it[1]==3 then add(it[2] and 1 or 0) end end;for i=1,#p[12] do h=__hash(p[12][i],h) end;return h end',
    `if __hash(__PROGRAM,5381.0)~=${encodeNumberExpression(integrityHash, runtimeProtection)} then ${luaErrBytes('Bytecode integrity failed')} end`,
    `if __ph1~=${encodeNumberExpression(payloadChecksumA, runtimeProtection)} or __ph2~=${encodeNumberExpression(payloadChecksumB, runtimeProtection)} then ${luaErrBytes('Payload integrity failed')} end`,
    '__K6=nil',
    `local __route={};local __routeBytes=${routeBytesEncoded};for __i=1,#__routeBytes,2 do __route[__byte(__routeBytes,__i)]=__byte(__routeBytes,__i+1) end;__routeBytes=nil;local __knownVMOps={};local __knownOpsBytes=${validOpsEncoded};for __i=1,#__knownOpsBytes do __knownVMOps[__byte(__knownOpsBytes,__i)]=true end;__knownOpsBytes=nil;local __vmRegisterFields={};local __registerBytes=${registerFieldsEncoded};local __ri=1;while __ri<=#__registerBytes do local __op=__byte(__registerBytes,__ri);__ri=__ri+1;local __count=__byte(__registerBytes,__ri);__ri=__ri+1;local __fields={};for __fi=1,__count do __fields[__fi]=__byte(__registerBytes,__ri);__ri=__ri+1 end;__vmRegisterFields[__op]=__fields end;__registerBytes=nil;local __OPAL_OPS={};local __opalMapBytes=${opalMapEncoded};for __i=1,#__opalMapBytes do __OPAL_OPS[__i]=__byte(__opalMapBytes,__i) end;__opalMapBytes=nil;local __ONYX_OPS={};local __onyxMapBytes=${onyxMapEncoded};for __i=1,#__onyxMapBytes do __ONYX_OPS[__i]=__byte(__onyxMapBytes,__i) end;__onyxMapBytes=nil`,
    'local function __validInteger(v,lo,hi)return type(v)=="number" and v%1==0 and v>=lo and v<=hi end',
    'local function __instructionGuard(op,a,b,c,d,pos,seed)local h=(seed*1.0+__FG[1]*17.0+__FG[2]*31.0+__FG[3]*47.0+__FG[4]*61.0+__FG[5]*73.0+__FG[6]*89.0+__FG[7]*101.0+__FG[8]*113.0+__FG[9]*127.0)%__guardMod;local values={op,a,b,c,d,pos,__FG[1],__FG[2],__FG[3],__FG[4],__FG[5],__FG[6],__FG[7],__FG[8],__FG[9]};for vi=1,#values do local v=values[vi];local low=v%__mixMod;local high=__floor(v/__mixMod)%__mixMod;h=(h*257.0+low+high*17.0+(h%251.0)*(low%251.0)+vi*29.0)%__guardMod;h=(h*257.0+high+(low*high)%__mixMod+(low*low+high*high)%__mixMod+vi*113.0)%__guardMod end;return __floor(h) end',
    'local function __selfGuard(p,d,parentMax,parentUpvalues)',
    `d=(d or 0)+1;if d>${encodeNumberExpression(128, runtimeProtection)} or type(p)~=__typeTable or not __validInteger(p[1],0,${encodeNumberExpression(65535, runtimeProtection)}) or not __validInteger(p[2],0,${encodeNumberExpression(1000000, runtimeProtection)}) or not __validInteger(p[3],0,p[2]) or p[2]<p[3]+p[1] or type(p[4])~="boolean" or (p[14]~=1 and p[14]~=2) then ${luaErrBytes('Runtime structure check failed')} end`,
    `for j=5,13 do if type(p[j])~=__typeTable then ${luaErrBytes('Runtime array check failed')} end end;if type(p[15])~=__typeTable or type(p[16])~=__typeTable then ${luaErrBytes('Runtime array check failed')} end`,
    `local n=#p[6];if n>${encodeNumberExpression(1000000, runtimeProtection)} or #p[7]~=n or #p[8]~=n or #p[9]~=n or #p[10]~=n or #p[5]>${encodeNumberExpression(65535, runtimeProtection)} or #p[11]>${encodeNumberExpression(1000000, runtimeProtection)} or #p[12]>${encodeNumberExpression(65535, runtimeProtection)} or #p[13]~=n or not __validInteger(p[19],1,__guardMax) or not __validInteger(p[20],1,65535) then ${luaErrBytes('Invalid array size')} end`,
    `for i=1,#p[5] do local u=p[5][i];if type(u)~=__typeTable or not __validInteger(u[1],0,1) or not __validInteger(u[2],1,9007199254740991) then ${luaErrBytes('Invalid upvalue index')} end;if u[1]==0 and (not parentMax or u[2]>parentMax) then ${luaErrBytes('Invalid upvalue index')} end;if u[1]==1 and (not parentUpvalues or u[2]>parentUpvalues) then ${luaErrBytes('Invalid upvalue index')} end end`,
    `for reg,flag in __pairs(p[15]) do if not __validInteger(reg,1,p[2]) or flag~=true then ${luaErrBytes('Invalid fresh register map')} end end`,
    `for i=1,#p[11] do local c=p[11][i];if type(c)~=__typeTable or not __validInteger(c[1],0,3) then ${luaErrBytes('Invalid constant type')} end;if c[1]==1 then if type(c[2])~=__typeTable then ${luaErrBytes('Invalid string constant')} end;for z=1,#c[2] do if type(c[2][z])~="string" then ${luaErrBytes('Invalid string constant')} end end elseif c[1]==2 and (type(c[2])~="number" or type(c[3])~="string") then ${luaErrBytes('Invalid number constant')} elseif c[1]==3 and type(c[2])~="boolean" then ${luaErrBytes('Invalid boolean constant')} end end`,
    `local __layoutSeen={};for j=1,4 do local slot=p[16][j];if not __validInteger(slot,1,4) or __layoutSeen[slot] then ${luaErrBytes('Invalid operand layout')} end;__layoutSeen[slot]=true end;local __layoutMix=(p[16][1]*17+p[16][2]*31+p[16][3]*47+p[16][4]*61+p[3]*3+p[14]*11+(p[20]%256)*17+__floor(p[20]/256)*31)%256;for i=1,n do local raw=p[6][i];if not __validInteger(raw,0,255) then ${luaErrBytes('Invalid opcode')} end;for j=7,10 do if not __validInteger(p[j][i],0,9007199254740991) then ${luaErrBytes('Invalid operand')} end end;local storedGuard=p[13][i];if not __validInteger(storedGuard,0,__guardMax) then ${luaErrBytes('Flow integrity check')} end;local key=__x32(__K3,((i*53+__K4*7+storedGuard+__layoutMix)%256));local op=__x32(raw,key);if not __knownVMOps[op] then ${luaErrBytes('Invalid opcode')} end;local guard=__instructionGuard(op,p[7][i],p[8][i],p[9][i],p[10][i],i,p[19]);if storedGuard~=guard then ${luaErrBytes('Flow integrity check')} end;local fields=__vmRegisterFields[op];if fields then for z=1,#fields do local v=p[6+fields[z]][i];if v>p[2] then ${luaErrBytes('Invalid register')} end end end`,
    `local om=p[14]==1 and __OPAL_OPS or __ONYX_OPS;if op==om[${opcodeSlot.JMP}] then local t=p[7][i];if t<1 or t>n+1 then ${luaErrBytes('Invalid jump')} end elseif op==om[${opcodeSlot.JMPIF}] or op==om[${opcodeSlot.JMPIFNOT}] then local t=p[8][i];if t<1 or t>n+1 then ${luaErrBytes('Invalid jump')} end elseif op==om[${opcodeSlot.FORLOOP}] then local t=p[10][i];if t<1 or t>n+1 then ${luaErrBytes('Invalid jump')} end elseif op==om[${opcodeSlot.TFORLOOP}] then local t=p[9][i];if t<1 or t>n+1 then ${luaErrBytes('Invalid jump')} end end`,
    `if op==om[${opcodeSlot.SUPER_MOVE}] then local packed=p[10][i];local opId=packed%32;local dest=__floor(packed/32);if opId>${encodeNumberExpression(18, runtimeProtection)} or dest<1 or dest>p[2] or packed>${encodeNumberExpression(32000018, runtimeProtection)} then ${luaErrBytes('Invalid superoperator descriptor')} end end`,
    `if op==om[${opcodeSlot.SUPER_UNARY_MOVE}] then local packed=p[10][i];local opId=packed%8;local dest=__floor(packed/8);if opId>3 or dest<1 or dest>p[2] or packed>${encodeNumberExpression(8000003, runtimeProtection)} then ${luaErrBytes('Invalid unary superoperator descriptor')} end end`,
    `if op==om[${opcodeSlot.LOADK}] then local k=p[8][i];if k<1 or k>#p[11] then ${luaErrBytes('Invalid constant index')} end elseif op==om[${opcodeSlot.GETGLOBAL}] or op==om[${opcodeSlot.SETGLOBAL}] then local k=p[8][i];if k<1 or k>#p[11] or p[11][k][1]~=1 then ${luaErrBytes('Invalid global key')} end elseif op==om[${opcodeSlot.CLOSURE}] then local k=p[8][i];if k<1 or k>#p[12] then ${luaErrBytes('Invalid closure index')} end elseif op==om[${opcodeSlot.GETUPVAL}] or op==om[${opcodeSlot.SETUPVAL}] then if p[8][i]<1 or p[8][i]>#p[5] then ${luaErrBytes('Invalid upvalue index')} end end`,
    `if op==om[${opcodeSlot.CALL}] or op==om[${opcodeSlot.CALLVAR}] then local a=p[7][i];local b=p[8][i];local c=p[9][i];if b<1 or a+b-1>p[2] or (c~=65535 and c>0 and a+c-1>p[2]) then ${luaErrBytes('Invalid call range')} end elseif op==om[${opcodeSlot.RETURN}] or op==om[${opcodeSlot.RETURNVAR}] or op==om[${opcodeSlot.VARARG}] then local a=p[7][i];local b=p[8][i];if b>0 and a+b-1>p[2] then ${luaErrBytes('Invalid register range')} end elseif op==om[${opcodeSlot.RETURNMULTI}] then local a=p[7][i];local b=p[8][i];if b>0 and a+b-1>p[2] then ${luaErrBytes('Invalid register range')} end elseif op==om[${opcodeSlot.SELF}] then if p[7][i]+1>p[2] then ${luaErrBytes('Invalid register range')} end elseif op==om[${opcodeSlot.TFORLOOP}] then if p[7][i]+2+p[8][i]>p[2] then ${luaErrBytes('Invalid register range')} end end;p[6][i]=op`,
    'end',
    'for i=1,#p[12] do __selfGuard(p[12][i],d,p[2],#p[5]) end',
    'end',
    '__selfGuard(__PROGRAM)',
    'local function __remapDispatch(p)for i=1,#p[6] do p[6][i]=__permuteDispatch(p[6][i]) end;for i=1,#p[12] do __remapDispatch(p[12][i]) end end;__remapDispatch(__PROGRAM);__dispatchKeys=nil;__permuteDispatch=nil',
    '__rv=nil;__rb=nil;__rp=nil;__raw=nil;__cur=nil',
    '__routeReady=true',
    `local __invalidOpcode=function()${luaErrBytes('Invalid virtual instruction')} end`,
    'local function __VM(__p,__arguments,__up,...)',
        vmRegisterSetup,
    'local __argCount=__select(\'#\',...);local __varargCount=__max(0,__argCount-__p[1]);local __varargs={["n"]=__varargCount};for __i=1,__varargCount do __varargs[__i]=__select(__i+__p[1],...) end;__up=__up or {}',
    'for __i=1,__p[1] do __set(__r,__i+__p[3],__arguments[__i]) end',
    'local __OPS6,__OPS7,__OPS8,__OPS9,__OPS10=__p[6],__p[7],__p[8],__p[9],__p[10]',
    'while true do',
    'local __pcIdx=__pc;local __opRaw=__OPS6[__pcIdx];if not __opRaw then return end;__pc=__pc+1',
    'local __op=__opRaw;local __a=__OPS7[__pcIdx] or 0;local __b=__OPS8[__pcIdx] or 0;local __c=__OPS9[__pcIdx] or 0;local __d=__OPS10[__pcIdx] or 0',
    'local __bk=__route[__op]',
    `if __p[14]==1 then if __bk==1 then ${chainsOPAL[1]} else if __bk==2 then ${chainsOPAL[2]} else ${chainsOPAL[3]} end end else if __bk==1 then ${chainsONYX[1]} else if __bk==2 then ${chainsONYX[2]} else ${chainsONYX[3]} end end end`,
    'end end',
    `local __sealMod=${encodeNumberExpression(sealModulus, runtimeProtection)};local __sealExpected=${encodeNumberExpression(sealExpected, runtimeProtection)};local __sealRotation=${encodeNumberExpression(sealRotation, runtimeProtection)};local __sealCharMix=0;for __sealTailIndex=1,${encodeOpaqueInteger(sealCount)} do local __sealSlot=__sealOrder[__sealTailIndex];__sealCharMix=${sealMathName}[${encodeOpaqueInteger(sealMathSlots.sumProductAddMod)}](__sealCharMix,__byte(__sealText,__sealTailIndex),__sealWeights[__sealSlot],__sealTailIndex,__sealRotation,__sealMod) end;local __sealKeyMix=${sealMathName}[${encodeOpaqueInteger(sealMathSlots.weightedFourMod)}](__K1,__K2,__K3,__K4,__sealMod);if #__sealText~=${sealCount} or ${sealMathName}[${encodeOpaqueInteger(sealMathSlots.sumThreeMod)}](__sealBase,__sealCharMix,__sealKeyMix,__sealMod)~=__sealExpected then ${luaErrBytes('Runtime build seal mismatch')} end;${sealMathName}=nil`,
    `local __entry={__VM,__PROGRAM};return __entry[1](__entry[2],{}, {}, ...)`
  ];

  // Vị trí constant pool thay đổi theo từng build; p[11] chỉ còn là bảng mồi rỗng.
  // Điểm khởi chạy VM dùng truy cập bảng gián tiếp để tránh mẫu hook return VM cố định.
  const constantPoolSlot = randomInteger(21, 31);
  for (let index = 0; index < layer2.length; index++) {
    if (typeof layer2[index] === 'string') {
      layer2[index] = layer2[index].replaceAll('p[11]', `p[${constantPoolSlot}]`);
    }
  }
  const parserTableIndex = layer2.findIndex(line => line.startsWith('local p={__rv()'));
  if (parserTableIndex < 0 || !layer2[parserTableIndex].includes('p[16]={}')) {
    throw new Error('Unable to initialize the randomized constant-pool slot.');
  }
  layer2[parserTableIndex] = layer2[parserTableIndex].replace(
    'p[16]={}',
    `p[16]={};p[${constantPoolSlot}]={}`
  );

  const selfGuardArrayIndex = layer2.findIndex(line => line.startsWith('for j=5,13 do if type(p[j])'));
  if (selfGuardArrayIndex < 0) {
    throw new Error('Unable to validate the randomized constant-pool slot.');
  }
  layer2[selfGuardArrayIndex] += `;if type(p[${constantPoolSlot}])~=__typeTable then ${luaErrBytes('Runtime array check failed')} end`;

  if (runtimeProtection) {
    const payloadIndex = layer2.indexOf('local __PAYL=__concat(__BLOB);__BLOB=nil');
    if (payloadIndex < 0) throw new Error('Unable to install payload region authentication.');
    layer2.splice(payloadIndex + 1, 0, buildPayloadRegionAuthRuntime(regionAuthentication));
  }

  if (runtimeProtection) {
    const vmPrologueIndex = layer2.findIndex(line =>
      typeof line === 'string' &&
      (line.startsWith('local __cache=__p[17];') || line.startsWith('local __boxed={};'))
    );
    if (vmPrologueIndex < 0) {
      throw new Error('Unable to install the runtime primitive snapshot check.');
    }
    layer2.splice(vmPrologueIndex + 1, 0, `if __typer(__G)~='table' or __typer(__byte)~='function' or __typer(__char)~='function' or __typer(__sub)~='function' or __typer(__tonumber)~='function' or __typer(__concat)~='function' or __typer(__select)~='function' or __typer(__pairs)~='function' or __typer(__next)~='function' or __typer(__getmeta)~='function' or __typer(__unpack)~='function' or __typer(__to)~='function' then ${luaErrBytes('Runtime primitive snapshot failed')} end;local __runtimeMid=(#__cB-#__cB%2)/2;if __concat({__sub(__cB,1,__runtimeMid),__sub(__cB,__runtimeMid+1,#__cB)})~=__cB or __char(__byte(__cB,1,#__cB))~=__cB then ${luaErrBytes('Runtime primitive behavior changed')} end`);
  }

  const bootstrapOrder = Array.from({ length: bootstrapLiteralPool.values.length }, (_, index) => index);
  for (let index = bootstrapOrder.length - 1; index > 0; index--) {
    const other = randomInteger(0, index);
    [bootstrapOrder[index], bootstrapOrder[other]] = [bootstrapOrder[other], bootstrapOrder[index]];
  }
  const bootstrapRemap = new Array(bootstrapOrder.length + 1);
  const bootstrapOriginalValues = bootstrapLiteralPool.values;
  bootstrapLiteralPool.values = bootstrapOrder.map((oldIndex, newIndex) => {
    bootstrapRemap[oldIndex + 1] = newIndex + 1;
    return bootstrapOriginalValues[oldIndex];
  });
  for (const section of [layer0, layer1, layer2]) {
    for (let index = 0; index < section.length; index++) {
      if (typeof section[index] === 'string') {
        section[index] = section[index].replace(/__SREF\((\d+)\)/g, (match, id) => {
          const replacement = bootstrapRemap[Number(id)];
          if (!replacement) throw new Error('Bootstrap literal reference remap failed.');
          return '__SREF(' + replacement + ')';
        });
      }
    }
  }
  const bootstrapNoiseCount = randomInteger(17, 41);
  for (let index = 0; index < bootstrapNoiseCount; index++) {
    const length = randomInteger(9, 37);
    const bytes = Array.from({ length }, () => randomInteger(33, 126));
    bootstrapLiteralPool.values.push({ bytes });
  }
  layer0.splice(2, 0, encodeBootstrapLiteralPool(bootstrapLiteralPool));
  reportProgress(94);


  const primitiveProbeNumber = randomInteger(12000, 90000);
  const bootstrapCapsule = `local __CAPSULE=function(__F)local __S="";local __E=nil;if __F then local __G=__F(1);if __G then __E=__G end end;if not __E then __E=_ENV or _G end;if not __E then return nil end;local __T=__E${luaFragmentedKey('string')};if not __T then return nil end;local __C=__T${luaFragmentedKey('char')};local __B=__T${luaFragmentedKey('byte')};local __ERR=__E${luaFragmentedKey('error')};if not __C or not __B or not __ERR then return nil end;local __SUB=__T${luaFragmentedKey('sub')};local __NUM=__E${luaFragmentedKey('tonumber')};if not __SUB or not __NUM then return nil end;${bootstrapWordPrelude};local __TABLE=__E${luaFragmentedKey('table')};local __TYPE0=__E${luaFragmentedKey('type')};local __BITLIB=__E${luaFragmentedKey('bit32')} or __E${luaFragmentedKey('bit')};local __PCALL0=__E${luaFragmentedKey('pcall')};local __BXOR=nil;if __TYPE0 and __TYPE0(__BITLIB)=='table' then __BXOR=__BITLIB${luaFragmentedKey('bxor')} end;if not __TYPE0 or __TYPE0(__BXOR)~='function' or __TYPE0(__PCALL0)~='function' then __BXOR=nil else local __bitOk,__bitValue=__PCALL0(__BXOR,305419896,2596069104);if not __bitOk or (__bitValue%4294967296)~=2290649224 then __BXOR=nil end end;local __XORBYTE=nil;local __floorX=function(v)return v-(v%1) end;local function __XOR(x,y)if __BXOR then return __BXOR(x,y)%4294967296 end;if not __XORBYTE then local __nib={};for __i=0,255 do local __a=__floorX(__i/16);local __b=__i%16;local __v,__p=0,1;for __j=1,4 do local __aa=__a%2;local __bb=__b%2;if __aa~=__bb then __v=__v+__p end;__a=__floorX(__a/2);__b=__floorX(__b/2);__p=__p*2 end;__nib[__i+1]=__v end;local __bytes={};for __a=0,255 do local __ah=__floorX(__a/16);local __al=__a%16;for __b=0,255 do local __bh=__floorX(__b/16);local __bl=__b%16;__bytes[__a*256+__b+1]=__nib[__ah*16+__bh+1]*16+__nib[__al*16+__bl+1] end end;__nib=nil;__XORBYTE=__bytes end;x=x%4294967296;y=y%4294967296;local __x0=x%256;local __x1=__floorX(x/256)%256;local __x2=__floorX(x/65536)%256;local __x3=__floorX(x/16777216)%256;local __y0=y%256;local __y1=__floorX(y/256)%256;local __y2=__floorX(y/65536)%256;local __y3=__floorX(y/16777216)%256;return __XORBYTE[__x0*256+__y0+1]+__XORBYTE[__x1*256+__y1+1]*256+__XORBYTE[__x2*256+__y2+1]*65536+__XORBYTE[__x3*256+__y3+1]*16777216 end;local __D=function(s,a,b,c,d,n,f,r1,r2,r3,r4)local __floor=function(v)return v-(v%1) end;local __BITS=32;local __xor=__XOR;local function __rot(x,k)local p=2^(__BITS-k);local h=__floor(x/p);local l=x%p;return (l*2^k+h)%4294967296 end;local function __stream(i)local w0,w1,w2,w3=a,b,(c+i*65579)%4294967296,d;w0=(w0+w1+r1)%4294967296;w3=__rot(__xor(w3,w0),16);w2=(w2+w3+r2)%4294967296;w1=__rot(__xor(w1,w2),12);w0=(w0+w1+r3)%4294967296;w3=__rot(__xor(w3,w0),16);w2=(w2+w3+r4)%4294967296;w1=__rot(__xor(w1,w2),12);return {w0%256,__floor(w0/256)%256,__floor(w0/65536)%256,__floor(w0/16777216)%256,w1%256,__floor(w1/256)%256,__floor(w1/65536)%256,__floor(w1/16777216)%256,w2%256,__floor(w2/256)%256,__floor(w2/65536)%256,__floor(w2/16777216)%256,w3%256,__floor(w3/256)%256,__floor(w3/65536)%256,__floor(w3/16777216)%256}end;local __index={};for z=1,#f do __index[__B(f,z)]=z-1 end;local __groups=__floor((n+3)/4);if #f~=94 or #s~=__groups*5 then __ERR(${luaQuotedStringLiteral(getBootstrapErrorCodes().E1)},0) end;local __cipher={};for g=0,__groups-1 do local v=0;for z=1,5 do local digit=__index[__B(s,g*5+z)];if digit==nil then __ERR(${luaQuotedStringLiteral(getBootstrapErrorCodes().E2)},0) end;v=v*94+digit end;if v>4294967295 then __ERR(${luaQuotedStringLiteral(getBootstrapErrorCodes().E3)},0) end;local p=g*4;__cipher[p+1]=__floor(v/16777216)%256;__cipher[p+2]=__floor(v/65536)%256;__cipher[p+3]=__floor(v/256)%256;__cipher[p+4]=v%256 end;local __parts={};local __chunk={};local __chunkCount=0;local __cache=-1;local __ks;for p=0,n-1 do local block=__floor(p/16);if block~=__cache then __ks=__stream(block);__cache=block end;local value=(__cipher[p+1]-__ks[p%16+1])%256;__chunkCount=__chunkCount+1;__chunk[__chunkCount]=__C(value);if __chunkCount>=1024 then __parts[#__parts+1]=__TABLE.concat(__chunk);__chunk={};__chunkCount=0 end end;if __chunkCount>0 then __parts[#__parts+1]=__TABLE.concat(__chunk) end;return __TABLE.concat(__parts) end;local __TYPE=__E[${luaEncodedBootstrapKey('type')}];local __CONCAT=__TABLE and __TABLE[${luaEncodedBootstrapKey('concat')}];local __SELECT=__E[${luaEncodedBootstrapKey('select')}];local __PAIRS=__E[${luaEncodedBootstrapKey('pairs')}];local __NEXT=__E[${luaEncodedBootstrapKey('next')}];local __GETMETA=__E[${luaEncodedBootstrapKey('getmetatable')}];local __TO=__E[${luaEncodedBootstrapKey('tostring')}];local __PCALL=__E[${luaEncodedBootstrapKey('pcall')}];local __UNPACK=(__TABLE and __TABLE[${luaEncodedBootstrapKey('unpack')}]) or __E[${luaEncodedBootstrapKey('unpack')}];local __PROBE=${luaEncodedBootstrapKey(canaries[1])};local __LS=__E[${luaEncodedBootstrapKey('loadstring')}];local __LOAD=__E[${luaEncodedBootstrapKey('load')}];if not __SUB or not __TYPE or not __NUM or not __CONCAT or not __SELECT or not __PAIRS or not __NEXT or not __GETMETA or not __TO or not __PCALL or not __UNPACK then return nil end;if __TYPE(__B)~='function' or __TYPE(__C)~='function' or __TYPE(__SUB)~='function' or __TYPE(__ERR)~='function' or __TYPE(__TYPE)~='function' or __TYPE(__NUM)~='function' or __TYPE(__CONCAT)~='function' or __TYPE(__SELECT)~='function' or __TYPE(__PAIRS)~='function' or __TYPE(__NEXT)~='function' or __TYPE(__GETMETA)~='function' or __TYPE(__TO)~='function' or __TYPE(__PCALL)~='function' or __TYPE(__UNPACK)~='function' or __TYPE(__E)~='table' or __TYPE(__TABLE)~='table' then return nil end;if __TYPE(__PROBE)~='string' or #__PROBE<8 then return nil end;local __MID=(#__PROBE-#__PROBE%2)/2;local __LEFT=__SUB(__PROBE,1,__MID);local __RIGHT=__SUB(__PROBE,__MID+1,#__PROBE);if __CONCAT({__LEFT,__RIGHT})~=__PROBE then return nil end;if __C(__B(__PROBE,1,#__PROBE))~=__PROBE then return nil end;if __NUM(${luaQuotedStringLiteral(String(primitiveProbeNumber))})~=${primitiveProbeNumber} or __TO(${primitiveProbeNumber})~=${luaQuotedStringLiteral(String(primitiveProbeNumber))} then return nil end;local __pcallOk,__pcallValue=__PCALL(function()return ${primitiveProbeNumber} end);if not __pcallOk or __pcallValue~=${primitiveProbeNumber} then return nil end;local __errorOk=__PCALL(function()__ERR('thodev probe')end);if __errorOk then return nil end;if __SELECT('#','a','b')~=2 or __SELECT(2,'a','b')~='b' then return nil end;local __probeKey={};local __probeTable={};__probeTable[__probeKey]=${primitiveProbeNumber};local __nextKey,__nextValue=__NEXT(__probeTable);if __nextKey~=__probeKey or __nextValue~=${primitiveProbeNumber} then return nil end;local __iterator,__state,__control=__PAIRS(__probeTable);local __pairKey,__pairValue=__iterator(__state,__control);if __pairKey~=__probeKey or __pairValue~=${primitiveProbeNumber} then return nil end;if __GETMETA({})~=nil then return nil end;local __unpackA,__unpackB=__UNPACK({${primitiveProbeNumber},${primitiveProbeNumber+1}});if __unpackA~=${primitiveProbeNumber} or __unpackB~=${primitiveProbeNumber+1} then return nil end;if (__LS and __TYPE(__LS)~='function') or (__LOAD and __TYPE(__LOAD)~='function') then return nil end;return {__B,__C,__SUB,__F,__LS,__LOAD,__ERR,__TYPE,__NUM,__TABLE,__CONCAT,__SELECT,__PAIRS,__NEXT,__GETMETA,__UNPACK,__TO,${u32Name},${u32FloatName},${u32MaxName},${u32MaxFloatName},__XOR} end`;
  const runtimeSrc = [
    bootstrapCapsule,
    ...layer0,
    ...layer1,
    ...layer2,
    'end;return __INNER(...)',
    'end;return __MIDDLE(...)',
    'end;return __OUTER(__CAPSULE(function(level) return __SEAL_ENV end),...)'
  ].join(' ');

  let runtimeWithAliases = replaceLuaNumericLiteral(runtimeSrc, '4294967296.0', u32FloatName);
  runtimeWithAliases = replaceLuaNumericLiteral(runtimeWithAliases, '4294967295.0', u32MaxFloatName);
  runtimeWithAliases = replaceLuaNumericLiteral(runtimeWithAliases, '4294967296', u32Name);
  runtimeWithAliases = replaceLuaNumericLiteral(runtimeWithAliases, '4294967295', u32MaxName);
  const typeFixedSrc = replaceTypeCalls(sealPrefix + ' ' + runtimeWithAliases);
  const protectedTypeLiterals = replaceRuntimeTypeLiterals(typeFixedSrc);
  const renamedRuntime = renameSymbols(protectedTypeLiterals);
  const tailRouteName = '__' + Array.from({ length: 11 }, () =>
    'abcdefghijklmnopqrstuvwxyz'[randomInteger(0, 25)]
  ).join('');
  const tailRouteKeys = new Set();
  const createTailRouteKey = () => {
    let value;
    do { value = randomInteger(10000, 0x7fffffff); } while (tailRouteKeys.has(value));
    tailRouteKeys.add(value);
    return value;
  };
  const tailRouteKey = createTailRouteKey();
  const tailRouteEntries = [
    '[' + encodeOpaqueInteger(tailRouteKey) + ']=function(...)return(function(...) ' + renamedRuntime + ' end)(...) end'
  ];
  for (let index = 0, count = randomInteger(4, 7); index < count; index++) {
    tailRouteEntries.push('[' + encodeOpaqueInteger(createTailRouteKey()) + ']=function(...)return nil end');
  }
  for (let index = tailRouteEntries.length - 1; index > 0; index--) {
    const other = randomInteger(0, index);
    [tailRouteEntries[index], tailRouteEntries[other]] = [tailRouteEntries[other], tailRouteEntries[index]];
  }
  const finalOutput = '-- Protected by Toobf Obfuscator\n\nreturn(function(...) local ' + tailRouteName + '={' + tailRouteEntries.join(',') + '};return ' + tailRouteName + '[' + encodeOpaqueInteger(tailRouteKey) + '](...) end)(...)';
  reportProgress(100);
  return finalOutput;
  } finally {
    delete buildContext.bootstrapLiteralPool;
  }
}

// ============================================================
// SYMBOL RENAMER — đổi toàn bộ định danh thành tên rác
// ============================================================
// FIX lộ tên global: thay toàn bộ lời gọi builtin `type(...)` thành `__typer(...)`
// (được lấy qua bảng global bằng tên mã hoá ở layer2) — string-aware, bỏ qua chuỗi/comment.
function replaceTypeCalls(src) {
  const out = [];
  let pos = 0;
  const n = src.length;
  const prevNonWS = (t, before) => { let i = before - 1; while (i >= 0 && /\s/.test(t[i])) i -= 1; return i; };
  while (pos < n) {
    const ch = src[pos];
    if (ch === "'" || ch === '"') {
      const q = ch;
      out.push(ch); pos += 1;
      while (pos < n) {
        const cur = src[pos];
        out.push(cur); pos += 1;
        if (cur === '\\' && pos < n) { out.push(src[pos]); pos += 1; }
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
        const ep = cp < 0 ? n : cp + close.length;
        out.push(src.slice(pos, ep)); pos = ep;
      } else {
        const nl = src.indexOf('\n', pos);
        const ep = nl < 0 ? n : nl;
        out.push(src.slice(pos, ep)); pos = ep;
      }
      continue;
    }
    if (ch === '[') {
      const lb = src.slice(pos).match(/^\[(=*)\[/);
      if (lb) {
        const close = ']' + lb[1] + ']';
        const cs = pos + lb[0].length;
        const cp = src.indexOf(close, cs);
        const ep = cp < 0 ? n : cp + close.length;
        out.push(src.slice(pos, ep)); pos = ep;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const sp = pos;
      pos += 1;
      while (pos < n && /[A-Za-z0-9_]/.test(src[pos])) pos += 1;
      const id = src.slice(sp, pos);
      const pi = prevNonWS(src, sp);
      const pc = pi >= 0 ? src[pi] : '';
      const isProp = pc === ':' || (pc === '.' && src[pi - 1] !== '.');
      let k = pos;
      while (k < n && /\s/.test(src[k])) k += 1;
      const callsParen = src[k] === '(';
      if (id === 'type' && !isProp && callsParen) out.push('__typer');
      else out.push(id);
      continue;
    }
    out.push(ch);
    pos += 1;
  }
  return out.join('');
}

function replaceRuntimeTypeLiterals(source) {
  const protectedValues = new Set(['function', 'number', 'table', 'string', 'boolean']);
  let output = '';
  let position = 0;

  const longBracketEnd = start => {
    const opening = source.slice(start).match(/^\[(=*)\[/);
    if (!opening) return -1;
    const closing = ']' + opening[1] + ']';
    const closeAt = source.indexOf(closing, start + opening[0].length);
    return closeAt < 0 ? source.length : closeAt + closing.length;
  };

  while (position < source.length) {
    const character = source[position];

    if (character === '-' && source[position + 1] === '-') {
      const longEnd = source[position + 2] === '[' ? longBracketEnd(position + 2) : -1;
      const end = longEnd >= 0
        ? longEnd
        : (() => { const newline = source.indexOf('\n', position); return newline < 0 ? source.length : newline; })();
      output += source.slice(position, end);
      position = end;
      continue;
    }

    if (character === '[') {
      const end = longBracketEnd(position);
      if (end >= 0) {
        output += source.slice(position, end);
        position = end;
        continue;
      }
    }

    if (character === "'" || character === '"') {
      const start = position;
      const quote = character;
      position++;
      while (position < source.length) {
        const current = source[position++];
        if (current === '\\' && position < source.length) {
          position++;
          continue;
        }
        if (current === quote) break;
      }
      const raw = source.slice(start, position);
      const complete = raw.length >= 2 && raw[raw.length - 1] === quote;
      const value = complete ? raw.slice(1, -1) : '';
      if (complete && !value.includes('\\') && protectedValues.has(value)) {
        output += luaFragmentedStringExpression(value);
      } else {
        output += raw;
      }
      continue;
    }

    output += character;
    position++;
  }
  return output;
}

function renameSymbols(src) {
  const kw = new Set(['and','break','do','else','elseif','end','false','for','function','if','in','local','nil','not','or','repeat','return','then','true','until','while','continue']);
  const gl = new Set(['loadstring', 'load', 'getfenv', '_ENV', '_G']);
  const renamed = new Map();
  const used = new Set([...kw, ...gl]);
  function newName() {
    const first = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';
    const rest = first + '23456789_';
    let c;
    do {
      const len = randomInteger(7, 14);
      let name = first[randomInteger(0, first.length - 1)];
      for (let i = 1; i < len; i++) name += rest[randomInteger(0, rest.length - 1)];
      c = name;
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
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[pos + 1] || ''))) {
      const start = pos;
      const isHex = src[pos] === '0' && (src[pos + 1] === 'x' || src[pos + 1] === 'X');
      if (isHex) {
        pos += 2;
        while (pos < src.length && /[0-9a-fA-F]/.test(src[pos])) pos += 1;
        if (src[pos] === '.' && src[pos + 1] !== '.') {
          pos += 1;
          while (pos < src.length && /[0-9a-fA-F]/.test(src[pos])) pos += 1;
        }
        if (src[pos] === 'p' || src[pos] === 'P') {
          pos += 1;
          if (src[pos] === '+' || src[pos] === '-') pos += 1;
          while (pos < src.length && /[0-9]/.test(src[pos])) pos += 1;
        }
      } else {
        if (src[pos] === '.') pos += 1;
        while (pos < src.length && /[0-9]/.test(src[pos])) pos += 1;
        if (src[pos] === '.' && src[pos + 1] !== '.') {
          pos += 1;
          while (pos < src.length && /[0-9]/.test(src[pos])) pos += 1;
        }
        if (src[pos] === 'e' || src[pos] === 'E') {
          pos += 1;
          if (src[pos] === '+' || src[pos] === '-') pos += 1;
          while (pos < src.length && /[0-9]/.test(src[pos])) pos += 1;
        }
      }
      out += src.slice(start, pos);
      continue;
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
  const watermarkId = new Uint8Array(16);
  randomFillSync(watermarkId);
  const watermarkText = 'TOOBFWM1:' + Buffer.from(watermarkId).toString('hex');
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
  prototype.constants.push({ type: 'String', value: watermarkText });
  reportProgress(38);
  assignDualVmKinds(prototype, randomInteger(1, 2));
  flattenControlFlow(prototype, 1, 16000);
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
    watermarkId,
    rollSeed: randomInteger(1, 255),
    flowKeyA: randomInteger(1, 255),
    flowKeyB: randomInteger(1, 255),
    flowGuard: createFlowGuardParameters(),
    integrity: createIntegrityParameters(),
    operandRollModulus: randomInteger(50021, 65520),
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
