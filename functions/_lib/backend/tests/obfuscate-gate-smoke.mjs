import assert from 'node:assert/strict';
import { createObfuscationGate, createRateLimiter } from '../../obfuscate-gate.js';

const limiter = createRateLimiter({ windowMs: 60_000, maxEntries: 64 });
assert.equal(limiter.consume('account:a', 2, 1000), true);
assert.equal(limiter.consume('account:a', 2, 2000), true);
assert.equal(limiter.consume('account:a', 2, 3000), false);
assert.equal(limiter.consume('account:b', 2, 3000), true);
assert.equal(limiter.consume('account:a', 2, 62_000), true);

const gate = createObfuscationGate({ maxActive: 1, maxQueued: 2 });
const first = gate.reserve();
const second = gate.reserve();
const third = gate.reserve();
assert.equal(gate.reserve(), null, 'The gate only rejects when its bounded queue is full.');
assert.equal(await first.ready, true);
first.release();
assert.equal(await second.ready, true, 'The second job starts when the active job releases its slot.');
second.release();
assert.equal(await third.ready, true, 'The third job starts after the second job.');
third.release();
assert.deepEqual(gate.snapshot(), { active: 0, queued: 0, maximumActive: 1, maximumQueued: 2 });

const cancellable = createObfuscationGate({ maxActive: 1, maxQueued: 1 });
const active = cancellable.reserve();
const waiting = cancellable.reserve();
waiting.cancel();
assert.equal(await waiting.ready, false);
assert.deepEqual(cancellable.snapshot(), { active: 1, queued: 0, maximumActive: 1, maximumQueued: 1 });
active.release();
assert.deepEqual(cancellable.snapshot(), { active: 0, queued: 0, maximumActive: 1, maximumQueued: 1 });

process.stdout.write('PASS account/IP rate limiter and cancellable obfuscation queue.\n');
