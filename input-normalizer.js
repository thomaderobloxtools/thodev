export function normalizeInputCode(value) {
  let source = String(value ?? '');

  if (source.charCodeAt(0) === 0xfeff) {
    source = source.slice(1);
  }

  source = source.replace(/\r\n?/g, '\n');

  const fence = String.fromCharCode(96).repeat(3);
  const pattern = new RegExp(
    '^\\s*' + fence + '(?:lua|luau|lua5\\.[1-5]|luajit)?[ \\t]*\\n([\\s\\S]*?)\\n' +
    fence + '[ \\t]*$',
    'i'
  );
  const fenced = source.match(pattern);

  if (fenced) {
    source = fenced[1];
  }

  return source;
}
