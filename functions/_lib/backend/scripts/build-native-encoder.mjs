import { spawnSync } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'native', 'payload_encoder.cpp');
const outputDirectory = join(root, 'build');
const output = join(outputDirectory, process.platform === 'win32' ? 'tdev-payload-encoder.exe' : 'tdev-payload-encoder');
const compiler = process.env.CXX?.trim() || 'g++';

try {
  const [sourceInfo, outputInfo] = await Promise.all([stat(source), stat(output)]);
  if (outputInfo.isFile() && outputInfo.mtimeMs >= sourceInfo.mtimeMs) {
    console.log('Native payload encoder is already up to date.');
    process.exit(0);
  }
} catch {
  // A missing source or binary is handled by the compiler step below.
}

const probe = spawnSync(compiler, ['--version'], { encoding: 'utf8', timeout: 10000 });
if (probe.error || probe.status !== 0) {
  console.warn('Native payload encoder unavailable; WebAssembly/JavaScript fallback will be used.');
  process.exit(0);
}

await mkdir(outputDirectory, { recursive: true });
const args = process.platform === 'win32'
  ? ['-std=c++20', '-O3', '-DNDEBUG', '-Wall', '-Wextra', source, '-o', output]
  : ['-std=c++20', '-O3', '-DNDEBUG', '-Wall', '-Wextra', '-pipe', source, '-o', output];
const result = spawnSync(compiler, args, {
  cwd: root,
  encoding: 'utf8',
  timeout: 90000,
  maxBuffer: 4 * 1024 * 1024
});

if (result.error || result.status !== 0) {
  console.error(result.stderr || result.error?.message || 'Native encoder compilation failed.');
  process.exit(1);
}
if (result.stderr?.trim()) console.warn(result.stderr.trim());
console.log('Native payload encoder ready: ' + output);
