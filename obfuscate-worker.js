import { parentPort, workerData } from 'node:worker_threads';
import { obfuscateLua } from './obfuscator.js';

try {
  const output = await obfuscateLua(workerData.source, {
    runtimeProtection: true,
    language: workerData.language || 'auto'
  });

  if (typeof output !== 'string' || !output.length) {
    throw new Error('Không tạo được output.');
  }

  parentPort.postMessage({ ok: true, output });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    name: error && error.name ? error.name : 'Error',
    message: error && error.message ? error.message : 'Lỗi obfuscate.',
    line: Number.isInteger(error && error.line) ? error.line : null,
    column: Number.isInteger(error && error.column) ? error.column : null
  });
}
