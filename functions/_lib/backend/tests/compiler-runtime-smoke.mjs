import assert from 'node:assert/strict';
import { loadLuaRsNode } from 'omnilua/node';
import { obfuscateLua } from '../obfuscator.js';

const marker = 'THODEV_OMNILUA_COMPILER_SMOKE';
const source = [
  'local total = 0',
  'for i = 1, 50 do total = total + i end',
  'print("' + marker + '", total)',
  'return total'
].join('\n');
const expected = 1275;
const output = await obfuscateLua(source, {
  language: 'auto',
  runtimeProtection: true
});
assert.ok(output.length > source.length);

for (const version of ['5.1', '5.2', '5.3', '5.4', '5.5']) {
  const stdout = [];
  const { lua } = await loadLuaRsNode({
    version,
    onStdout: chunk => stdout.push(String(chunk))
  });
  lua.setLimits({
    maxInstructions: 30000000,
    maxMemory: 64 * 1024 * 1024,
    strict: true
  });

  const result = lua.tryExec(output);
  assert.equal(result.ok, true, version + ': ' + (result.error || lua.lastTrip() || 'execution failed'));
  const text = stdout.join('');
  assert.ok(text.includes(marker), version + ': output marker missing');
  assert.ok(text.includes(String(expected)), version + ': output value mismatch');
  process.stdout.write('PASS in-browser compiler runtime Lua ' + version + '\n');
}

process.stdout.write('PASS obfuscated output executes in sandboxed Lua 5.1-5.5 WebAssembly runtime\n');
