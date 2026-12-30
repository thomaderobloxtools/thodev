export function createRateLimiter({ windowMs = 60_000, maxEntries = 4096 } = {}) {
  if (!Number.isSafeInteger(windowMs) || windowMs < 1000 ||
      !Number.isSafeInteger(maxEntries) || maxEntries < 32) {
    throw new TypeError('Invalid rate limiter configuration.');
  }
  const buckets = new Map();
  return {
    consume(key, limit, now = Date.now()) {
      const bucketKey = String(key || '');
      if (!bucketKey || !Number.isSafeInteger(limit) || limit < 1) return false;
      if (buckets.size >= maxEntries) {
        for (const [entryKey, entry] of buckets) {
          if (now - entry.startedAt >= windowMs) buckets.delete(entryKey);
        }
        if (buckets.size >= maxEntries && !buckets.has(bucketKey)) return false;
      }
      const current = buckets.get(bucketKey);
      if (!current || now - current.startedAt >= windowMs || now < current.startedAt) {
        buckets.set(bucketKey, { startedAt: now, count: 1 });
        return true;
      }
      if (current.count >= limit) return false;
      current.count += 1;
      return true;
    },
    clear() { buckets.clear(); }
  };
}

export function createObfuscationGate({ maxActive = 1, maxQueued = 3 } = {}) {
  if (!Number.isSafeInteger(maxActive) || maxActive < 1 ||
      !Number.isSafeInteger(maxQueued) || maxQueued < 0) {
    throw new TypeError('Invalid obfuscation gate configuration.');
  }
  let active = 0;
  const queue = [];

  function activate(entry) {
    if (entry.state !== 'queued') return;
    entry.state = 'active';
    active += 1;
    entry.resolveReady(true);
  }

  function pump() {
    while (active < maxActive && queue.length) activate(queue.shift());
  }

  return {
    reserve() {
      if (active < maxActive) {
        active += 1;
        let released = false;
        return {
          position: 1,
          ready: Promise.resolve(true),
          cancel() {},
          release() {
            if (released) return;
            released = true;
            active = Math.max(0, active - 1);
            pump();
          }
        };
      }
      if (queue.length >= maxQueued) return null;
      let resolveReady;
      const ready = new Promise(resolve => { resolveReady = resolve; });
      const entry = { state: 'queued', resolveReady, position: queue.length + 2 };
      queue.push(entry);
      return {
        position: entry.position,
        ready,
        cancel() {
          if (entry.state !== 'queued') return;
          entry.state = 'cancelled';
          const index = queue.indexOf(entry);
          if (index >= 0) queue.splice(index, 1);
          entry.resolveReady(false);
        },
        release() {
          if (entry.state === 'queued') {
            entry.state = 'cancelled';
            const index = queue.indexOf(entry);
            if (index >= 0) queue.splice(index, 1);
            entry.resolveReady(false);
            return;
          }
          if (entry.state !== 'active') return;
          entry.state = 'released';
          active = Math.max(0, active - 1);
          pump();
        }
      };
    },
    snapshot() { return { active, queued: queue.length, maximumActive: maxActive, maximumQueued: maxQueued }; }
  };
}
