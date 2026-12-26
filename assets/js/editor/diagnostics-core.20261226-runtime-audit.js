function blankRange(chars, start, end) {
  for (let index = start; index < end; index += 1) {
    if (chars[index] !== '\n' && chars[index] !== '\r') chars[index] = ' ';
  }
}

function readLongBracket(source, start) {
  const match = source.slice(start).match(/^\[(=*)\[/);
  if (!match) return null;
  const close = ']' + match[1] + ']';
  const end = source.indexOf(close, start + match[0].length);
  return { end: end < 0 ? source.length : end + close.length };
}

export function maskLuaNonCode(source) {
  const text = String(source || '');
  const chars = text.split('');
  let index = 0;

  while (index < text.length) {
    const current = text[index];
    if (current === '-' && text[index + 1] === '-') {
      const long = readLongBracket(text, index + 2);
      if (long) {
        blankRange(chars, index, long.end);
        index = long.end;
      } else {
        let end = text.indexOf('\n', index + 2);
        if (end < 0) end = text.length;
        blankRange(chars, index, end);
        index = end;
      }
      continue;
    }

    if (current === '"' || current === "'") {
      const quote = current;
      const start = index++;
      while (index < text.length) {
        if (text[index] === '\\') {
          index += Math.min(2, text.length - index);
          continue;
        }
        if (text[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      blankRange(chars, start, index);
      continue;
    }

    if (current === '[') {
      const long = readLongBracket(text, index);
      if (long) {
        blankRange(chars, index, long.end);
        index = long.end;
        continue;
      }
    }

    if (current.charCodeAt(0) === 96) {
      return { masked: chars.join(''), hasInterpolation: true };
    }
    index += 1;
  }

  return { masked: chars.join(''), hasInterpolation: false };
}

function sourcePosition(source, index) {
  const before = source.slice(0, index);
  const line = (before.match(/\n/g) || []).length + 1;
  return { line, column: index - before.lastIndexOf('\n') };
}

function addRuntimeWarnings(masked, warnings) {
  const unconditionalLoop = /\bwhile\s*\(?\s*true\s*\)?\s*do\b/g;
  let match;
  while ((match = unconditionalLoop.exec(masked))) {
    const position = sourcePosition(masked, match.index);
    warnings.push({
      kind: 'warning',
      ...position,
      endColumn: position.column + match[0].length,
      message: 'Unconditional while loop detected. Verify that it reaches an exit or yields regularly; static analysis cannot prove termination.'
    });
  }

  const numericLoop = /\bfor\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?:\s*,\s*(-?\d+(?:\.\d+)?))?\s+do\b/g;
  while ((match = numericLoop.exec(masked))) {
    const first = Number(match[2]);
    const last = Number(match[3]);
    const step = match[4] === undefined ? 1 : Number(match[4]);
    if (!Number.isFinite(first) || !Number.isFinite(last) || !Number.isFinite(step) || step === 0) continue;
    const iterations = step > 0
      ? (last < first ? 0 : Math.floor((last - first) / step) + 1)
      : (last > first ? 0 : Math.floor((first - last) / -step) + 1);
    if (iterations < 100000) continue;

    const position = sourcePosition(masked, match.index);
    warnings.push({
      kind: 'warning',
      ...position,
      endColumn: position.column + match[0].length,
      message: 'Numeric loop has about ' + iterations.toLocaleString('en-US') + ' iterations from literal bounds. Review its runtime budget and whether it blocks the calling thread.'
    });
  }
}

export function findStaticLuaWarnings(source) {
  const text = String(source || '');
  const { masked, hasInterpolation } = maskLuaNonCode(text);
  const warnings = [];
  const originalLines = text.split('\n');

  for (let index = 0; index < originalLines.length; index += 1) {
    const line = originalLines[index];
    const trailing = line.match(/[ \t]+$/);
    if (trailing && /\S/.test(line.slice(0, -trailing[0].length)) && !/^\s*--/.test(line)) {
      const column = line.length - trailing[0].length + 1;
      warnings.push({
        kind: 'warning',
        line: index + 1,
        column,
        endColumn: line.length + 1,
        message: 'Trailing whitespace after code. Remove the extra spaces or tabs.'
      });
    }
  }

  if (!hasInterpolation) {
    const declaration = /\blocal\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g;
    let match;
    while ((match = declaration.exec(masked))) {
      const name = match[1];
      if (name === '_') continue;
      const references = masked.match(new RegExp('\\b' + name + '\\b', 'g')) || [];
      if (references.length !== 1) continue;
      const position = sourcePosition(masked, match.index);
      const column = position.column + match[0].indexOf(name);
      warnings.push({
        kind: 'warning',
        line: position.line,
        column,
        endColumn: column + name.length,
        message: 'Local variable "' + name + '" is declared but never referenced.'
      });
    }

    addRuntimeWarnings(masked, warnings);
  }

  warnings.sort((left, right) => left.line - right.line || left.column - right.column);
  return warnings;
}

export function getDiagnosticPosition(message, source) {
  const text = String(message || 'Syntax error');
  const patterns = [ /:(\d+):(\d+):/, /:(\d+):/, /\bline\s+(\d+)\b/i ];
  let line = 1;
  let column = 1;
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    line = Math.max(1, Number(match[1]) || 1);
    if (match[2]) column = Math.max(1, Number(match[2]) || 1);
    break;
  }
  const lines = String(source || '').split('\n');
  line = Math.min(line, Math.max(1, lines.length));
  column = Math.min(column, Math.max(1, (lines[line - 1] || '').length + 1));
  return { line, column, endColumn: Math.min(column + 1, (lines[line - 1] || '').length + 1) };
}
