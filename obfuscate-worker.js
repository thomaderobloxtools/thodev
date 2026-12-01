import { parentPort, workerData } from 'node:worker_threads';
import { TextDecoder } from 'node:util';
import { obfuscateLua } from './obfuscator.js';

try {
  const source = workerData.sourceBytes
    ? new TextDecoder('utf-8', { fatal: true }).decode(workerData.sourceBytes)
    : String(workerData.source || '');

  if (!source.trim()) {
    throw new Error('Tệp đang trống.');
  }

  const output = await obfuscateLua(source, {
    runtimeProtection: true,
    language: workerData.language || 'auto',
    onProgress(progress) {
      parentPort.postMessage({
        type: 'progress',
        progress
      });
    }
  });

  if (typeof output !== 'string' || !output.length) {
    throw new Error('Không tạo được output.');
  }

  parentPort.postMessage({
    type: 'result',
    ok: true,
    output
  });
} catch (error) {
  parentPort.postMessage({
    type: 'result',
    ok: false,
    name: error && error.name ? error.name : 'Error',
    message: error && error.message ? error.message : 'Lỗi obfuscate.',
    line: Number.isInteger(error && error.line) ? error.line : null,
    column: Number.isInteger(error && error.column) ? error.column : null
  });
}
