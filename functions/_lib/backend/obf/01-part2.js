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
