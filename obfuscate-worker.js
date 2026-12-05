import { parentPort, workerData } from 'node:worker_threads';
import { TextDecoder } from 'node:util';
import { createHash } from 'node:crypto';
import { obfuscateLua } from './obfuscator.js';
import { obfuscateSimpleLua } from './simple-obfuscator.js';

let sourceBytes = null;
let sourceSha256 = null;

try {
  const source = workerData.sourceBytes
    ? new TextDecoder('utf-8', { fatal: true }).decode(workerData.sourceBytes)
    : String(workerData.source || '');

  if (!source.trim()) {
    throw new Error('Tệp đang trống.');
  }

  sourceBytes = Buffer.byteLength(source, 'utf8');
  sourceSha256 = createHash('sha256').update(source, 'utf8').digest('hex');

  const obfuscator = workerData.mode === 'simple' ? obfuscateSimpleLua : obfuscateLua;
  const output = await obfuscator(source, {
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

  const outputBytes = new TextEncoder().encode(output);
  parentPort.postMessage({
    type: 'result',
    ok: true,
    outputBytes,
    outputCharacters: output.length
  }, [outputBytes.buffer]);
} catch (error) {
  parentPort.postMessage({
    type: 'result',
    ok: false,
    name: error && error.name ? error.name : 'Error',
    message: error && error.message ? error.message : 'Lỗi obfuscate.',
    line: Number.isInteger(error && error.line) ? error.line : null,
    column: Number.isInteger(error && error.column) ? error.column : null,
    dialect: error && typeof error.dialect === 'string' ? error.dialect : (workerData.language || 'auto'),
    tokenType: error && typeof error.tokenType === 'string' ? error.tokenType : null,
    tokenValue: error && (typeof error.tokenValue === 'string' || typeof error.tokenValue === 'number')
      ? String(error.tokenValue).slice(0, 48)
      : null,
    sourceBytes: Number.isInteger(sourceBytes) ? sourceBytes : null,
    sourceSha256: typeof sourceSha256 === 'string' ? sourceSha256 : null
  });
}
