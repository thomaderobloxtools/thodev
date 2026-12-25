import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLua } from '../obfuscator.js';

const source = await readFile(new URL('./fixtures/web-sample.lua', import.meta.url), 'utf8');
const output = await obfuscateLua(source, { runtimeProtection: true, language: 'auto' });
assert.match(output, /return\(function/);
assert.ok(Buffer.byteLength(output, 'utf8') > Buffer.byteLength(source, 'utf8'));

const luaBin = process.env.LUA_BIN;
if (!luaBin) {
  process.stdout.write('SKIP sample runtime execution because LUA_BIN is not configured.\n');
} else {
  const directory = await mkdtemp(join(tmpdir(), 'thodev-sample-runtime-'));
  const sourcePath = join(directory, 'sample.lua');
  try {
    await writeFile(sourcePath, output, 'utf8');
    const stdout = execFileSync(luaBin, [sourcePath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 2 * 1024 * 1024
    });
    assert.equal(stdout.trim(), 'Obfuscation In thodev.site');
    process.stdout.write(`PASS default editor sample on ${luaBin}\n`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
