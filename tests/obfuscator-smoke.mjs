import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLua } from '../obfuscator.js';

const cases = [
  {
    name: 'plain-lua',
    source: 'print("hello")',
    expected: 'hello',
    language: 'auto'
  },
  {
    name: 'symbols-and-strings',
    source: String.raw`local value = "@#$%^&*()-_=+[]{}\\|;:'\",.<>/?~"
print(value)`,
    expected: "@#$%^&*()-_=+[]{}\\|;:'\",.<>/?~",
    language: 'auto'
  },
  {
    name: 'luau-type-annotation',
    source: '--!strict\nlocal answer: number = 42\nprint(answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'table-and-arithmetic',
    source: 'local values = { left = 19, right = 23 }\nprint(values.left + values.right)',
    expected: '42',
    language: 'auto'
  }
];

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'tdev-vm-smoke-'));

try {
  for (const testCase of cases) {
    const output = await obfuscateLua(testCase.source, {
      runtimeProtection: true,
      language: testCase.language
    });

    assert.equal(typeof output, 'string', testCase.name + ': output must be a string');
    assert.ok(output.length > 100, testCase.name + ': output is unexpectedly short');

    const outputLines = output.split(/\r?\n/);
    assert.equal(outputLines.length, 2, testCase.name + ': expected exactly one header line and one runtime line');
    assert.ok(outputLines[0].startsWith('-- Obfuscator by tdev'), testCase.name + ': missing header line');
    assert.ok(outputLines[1].length > 0, testCase.name + ': missing code line');
    assert.ok(!/\[\s+\d+\s+\]\s*=/.test(output), testCase.name + ': opcode tables contain artificial token spacing');

    const outputPath = join(temporaryDirectory, testCase.name + '.lua');
    await writeFile(outputPath, output, 'utf8');

    let execution;
    try {
      execution = execFileSync('lua5.1', [outputPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch (error) {
      process.stderr.write('GENERATED_LUA_OUTPUT_START\\n' + output + '\\nGENERATED_LUA_OUTPUT_END\\n');
      throw error;
    }

    assert.equal(execution.trim(), testCase.expected, testCase.name + ': Lua runtime output mismatch');
    process.stdout.write('PASS ' + testCase.name + '\n');
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
