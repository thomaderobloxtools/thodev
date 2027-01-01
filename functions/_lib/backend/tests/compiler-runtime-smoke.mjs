import assert from 'node:assert/strict';
import { loadLuaRsNode } from 'omnilua/node';
import { LuauState } from 'luau-web';
import { obfuscateLua } from '../obfuscator.js';

const marker = 'THODEV_OMNILUA_COMPILER_SMOKE';
const source = [
  'local total = 0',
  'for i = 1, 50 do total = total + i end',
  'local values = { "a", "b", "c" }',
  'local length = #values',
  'local negative = -total',
  'local logical = not (length == 0)',
  'print("' + marker + '", total, length, negative, logical)',
  'return total'
].join('\n');
const expected = '1275\t3\t-1275\ttrue';
const output = await obfuscateLua(source, {
  language: 'auto',
  runtimeProtection: true
});
assert.ok(output.length > source.length);
assert.ok(output.startsWith('-- This file TDev Obfuscator v2.0.4 [https://thodev.site]\\n\\n'), 'Compiler output must include the v2.0.4 branded header.');
assert.doesNotMatch(output, /__sealStringChar/, 'Compiler output must not expose the stable seal string.char symbol.');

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
  if (!result.ok) {
    const errorText = String(result.error || lua.lastTrip() || 'execution failed');
    const symbol = errorText.match(/global '([^']+)'/)?.[1];
    const symbolIndex = symbol ? output.indexOf(symbol) : -1;
    const symbolContext = symbolIndex >= 0
      ? output.slice(Math.max(0, symbolIndex - 420), Math.min(output.length, symbolIndex + 420))
      : output.slice(0, 2400);
    process.stderr.write('BOOTSTRAP_SYMBOL_CONTEXT ' + version + ': ' + symbolContext + '\\n');
  }
  assert.equal(result.ok, true, version + ': ' + (result.error || lua.lastTrip() || 'execution failed'));
  const text = stdout.join('');
  assert.ok(text.includes(marker), version + ': output marker missing');
  assert.ok(text.includes(expected), version + ': output value mismatch (unary/length fusion)');

  lua.setLimits({
    maxInstructions: 5000000,
    maxMemory: 64 * 1024 * 1024,
    strict: false
  });
  const validSyntax = lua.tryExec(
    'local compile = loadstring or load; local chunk, syntaxError = compile([=[print("SYNTAX_CHECK_MUST_NOT_EXECUTE"); local value = 42; return value]=]); if not chunk then error(syntaxError or "syntax error", 0) end; return true'
  );
  assert.equal(validSyntax.ok, true, version + ': valid syntax must compile without executing the returned chunk');
  const invalidSyntax = lua.tryExec(
    'local compile = loadstring or load; local chunk, syntaxError = compile([=[local = 42]=]); if not chunk then error(syntaxError or "syntax error", 0) end; return true'
  );
  assert.equal(invalidSyntax.ok, false, version + ': malformed syntax must be rejected');
  assert.ok(!stdout.join('').includes('SYNTAX_CHECK_MUST_NOT_EXECUTE'), version + ': syntax analysis must never execute user source');
  process.stdout.write('PASS compile-only syntax check Lua ' + version + '\n');
  process.stdout.write('PASS in-browser compiler runtime Lua ' + version + '\n');
}

const luauOutput = await obfuscateLua(source, {
  language: 'luau',
  runtimeProtection: true
});
const luauStdout = [];
const luauState = await LuauState.createAsync({
  print: (...values) => luauStdout.push(values.map(String).join('\t')),
  warn: (...values) => luauStdout.push(values.map(String).join('\t'))
});
try {
  const validSyntax = luauState.loadstring('print("SYNTAX_CHECK_MUST_NOT_EXECUTE"); local value = 42; return value', 'thodev-syntax-check.luau', true);
  assert.equal(typeof validSyntax, 'function', 'valid Luau source must compile without being executed');
  assert.equal(luauStdout.length, 0, 'Luau syntax diagnostics must not execute user source');
  let invalidSyntaxRejected = false;
  try {
    const invalidSyntax = luauState.loadstring('local = 42', 'thodev-invalid.luau', true);
    invalidSyntaxRejected = typeof invalidSyntax !== 'function';
  } catch {
    invalidSyntaxRejected = true;
  }
  assert.equal(invalidSyntaxRejected, true, 'malformed Luau source must be rejected');
  const execute = luauState.loadstring(luauOutput, 'thodev-obfuscated.luau', true);
  assert.equal(typeof execute, 'function', 'Luau compiler must return an executable function');
  await execute();
} finally {
  luauState.destroy();
}
const luauText = luauStdout.join('');
assert.ok(luauText.includes(marker), 'Luau output marker missing');
assert.ok(luauText.includes(expected), 'Luau output value mismatch (unary/length fusion)');
process.stdout.write('PASS in-browser compiler runtime Luau\n');

process.stdout.write('PASS obfuscated output executes in sandboxed Lua 5.1-5.5 WebAssembly runtime\n');
