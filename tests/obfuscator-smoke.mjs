import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLua } from '../obfuscator.js';

const luaBin = process.env.LUA_BIN || 'lua5.1';

const cases = [
  {
    name: 'plain-lua',
    source: 'print("hello")',
    expected: 'hello',
    language: 'auto'
  },
  {
    name: 'symbols-and-strings',
    source: 'local value = "@#$%^&*()-_=+[]{}|;:,.<>/?~"; print(value)',
    expected: '@#$%^&*()-_=+[]{}|;:,.<>/?~',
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
    source: 'local values = { left = 19, right = 23 }; print(values.left + values.right)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'lua53-bitwise-and-floor-division',
    source: 'local value = (29 // 5) + (7 & 3); print(value)',
    expected: '8',
    language: 'auto'
  },
  {
    name: 'lua54-const-local',
    source: 'local answer<const> = 42; print(answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'luajit-basic',
    source: 'local value = 19 + 23; print(value)',
    expected: '42',
    language: 'luajit'
  },
  {
    name: 'lua55-basic',
    source: 'local value = 19 + 23; print(value)',
    expected: '42',
    language: 'lua55'
  },
  {
    name: 'roblox-getservice-style',
    source: '--!strict\nlocal game = {}\nfunction game:GetService(name: string)\n  return { Name = name }\nend\nlocal service = game:GetService("Players")\nprint(service.Name)',
    expected: 'Players',
    language: 'luau'
  }
];

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'tdev-vm-smoke-'));

try {
  for (const testCase of cases) {
    const progressValues = [];
    const output = await obfuscateLua(testCase.source, {
      runtimeProtection: true,
      language: testCase.language,
      onProgress(value) {
        progressValues.push(value);
      }
    });

    assert.ok(progressValues.length >= 5, testCase.name + ': progress stages were not reported');
    assert.equal(progressValues.at(-1), 100, testCase.name + ': progress did not complete');
    assert.ok(progressValues.every((value, index) => index === 0 || value >= progressValues[index - 1]), testCase.name + ': progress must be monotonic');

    assert.equal(typeof output, 'string', testCase.name + ': output must be a string');
    assert.ok(output.length > 100, testCase.name + ': output is unexpectedly short');

    const outputLines = output.split(/\r?\n/);
    assert.equal(outputLines.length, 2, testCase.name + ': expected exactly one header line and one runtime line');
    assert.ok(outputLines[0].startsWith('-- Obfuscator by tdev'), testCase.name + ': missing header line');
    assert.ok(outputLines[1].length > 0, testCase.name + ': missing code line');
    assert.ok(!/\[\s+\d+\s+\]\s*=/.test(output), testCase.name + ': opcode tables contain artificial token spacing');
    assert.ok(!/Invalid Base94 payload|Truncated payload|Bytecode integrity failed/.test(output), testCase.name + ': internal decoder messages are exposed in the source');
    assert.ok(!/['"][0-9a-f]{48,}['"]/i.test(output), testCase.name + ': long hexadecimal payload literal found');

    const outputPath = join(temporaryDirectory, testCase.name + '.lua');
    await writeFile(outputPath, output, 'utf8');

    let execution;
    try {
      execution = execFileSync(luaBin, [outputPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch (error) {
      process.stderr.write('Runtime: ' + luaBin + '\n');
      process.stderr.write('Generated output for ' + testCase.name + ':\n' + output + '\n');
      throw error;
    }

    assert.equal(execution.trim(), testCase.expected, testCase.name + ': Lua runtime output mismatch');
    process.stdout.write('PASS ' + luaBin + ' ' + testCase.name + '\n');
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
