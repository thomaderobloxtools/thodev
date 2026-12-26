import assert from 'node:assert/strict';
import {
  findStaticLuaWarnings,
  getDiagnosticPosition,
  maskLuaNonCode
} from '../../../../assets/js/editor/diagnostics-core.20261226-runtime-audit.js';

const source = [
  'local unused = 1',
  'local used = 2',
  'print(used)',
  'print("local hidden = 3") -- local commentOnly = 4',
  'print("done")  ',
  '-- comment with trailing spaces   '
].join('\n');

const warnings = findStaticLuaWarnings(source);
assert.equal(warnings.length, 2);
assert.deepEqual(
  warnings.map(item => [item.kind, item.line, item.message]),
  [
    ['warning', 1, 'Local variable "unused" is declared but never referenced.'],
    ['warning', 5, 'Trailing whitespace after code. Remove the extra spaces or tabs.']
  ]
);

const masked = maskLuaNonCode('local name = "hidden local ghost = 1" -- local comment = 2\nprint(name)');
assert.equal(masked.hasInterpolation, false);
assert.ok(!masked.masked.includes('ghost'));
assert.ok(!masked.masked.includes('comment'));
assert.ok(masked.masked.includes('local name'));

const interpolation = maskLuaNonCode('local value = \`hello {name}\`');
assert.equal(interpolation.hasInterpolation, true);
assert.equal(findStaticLuaWarnings('local value = \`hello {name}\`').length, 0);

const position = getDiagnosticPosition('thodev.lua:12:9: unexpected symbol', 'one\ntwo\nthree');
assert.deepEqual(position, { line: 3, column: 6, endColumn: 6 });
const clamped = getDiagnosticPosition('syntax error', 'print(1)');
assert.deepEqual(clamped, { line: 1, column: 1, endColumn: 2 });

const runtimeSource = [
  '-- while true do',
  'local text = "for i = 1, 1000000 do"',
  'while true do',
  '  task.wait()',
  'end',
  'for i = 1, 1000000 do',
  '  print(i)',
  'end',
  'for i = 10, 1, -1 do',
  '  print(i)',
  'end'
].join('\n');
const runtimeWarnings = findStaticLuaWarnings(runtimeSource);
assert.deepEqual(
  runtimeWarnings.map(item => [item.line, item.message]),
  [
    [3, 'Unconditional while loop detected. Verify that it reaches an exit or yields regularly; static analysis cannot prove termination.'],
    [6, 'Numeric loop has about 1,000,000 iterations from literal bounds. Review its runtime budget and whether it blocks the calling thread.']
  ],
  'Runtime warnings must ignore comments and strings, identify unconditional loops and large literal numeric loops, and preserve descending small loops.'
);

process.stdout.write('PASS static Lua warnings, string/comment masking and parser error positions\n');
