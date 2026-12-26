import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLua } from '../obfuscator.js';

const source = await readFile(new URL('./fixtures/web-sample.lua', import.meta.url), 'utf8');
const expected = 'Obfuscation In thodev.site';
const output = await obfuscateLua(source, { runtimeProtection: true, language: 'auto' });
assert.match(output, /return\(function/);
assert.ok(Buffer.byteLength(output, 'utf8') > Buffer.byteLength(source, 'utf8'));

const luaBin = process.env.LUA_BIN;
if (!luaBin) {
  process.stdout.write('SKIP sample runtime execution because LUA_BIN is not configured.\n');
} else {
  const directory = await mkdtemp(join(tmpdir(), 'thodev-sample-runtime-'));
  const sourcePath = join(directory, 'sample.source.lua');
  const outputPath = join(directory, 'sample.obfuscated.lua');
  try {
    await writeFile(sourcePath, source, 'utf8');
    await writeFile(outputPath, output, 'utf8');
    const directOutput = execFileSync(luaBin, [sourcePath], { encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
    assert.equal(directOutput.trim(), expected, 'the starter source must run before obfuscation');
    let protectedOutput;
    try {
      protectedOutput = execFileSync(luaBin, [outputPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
    } catch (error) {
      const errorText = String(error?.stderr || error?.message || error);
      const symbol = errorText.match(/global '([^']+)'/)?.[1];
      const symbolIndex = symbol ? output.indexOf(symbol) : -1;
      const symbolContext = symbolIndex >= 0
        ? output.slice(Math.max(0, symbolIndex - 420), Math.min(output.length, symbolIndex + 420))
        : output.slice(0, 2400);
      throw new Error('Obfuscated sample runtime failed: ' + errorText + '\\nSymbol context: ' + symbolContext);
    }
    assert.equal(protectedOutput.trim(), directOutput.trim(), 'the obfuscated starter sample must preserve direct Lua output');
    process.stdout.write(`PASS default editor sample on ${luaBin}\n`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
