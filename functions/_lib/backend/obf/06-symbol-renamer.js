import { randomInteger } from './05-dispatch-region.js';
export * from './05-dispatch-region.js';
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
export { replaceTypeCalls, renameSymbols };
