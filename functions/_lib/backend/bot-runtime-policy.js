import { randomInt } from 'node:crypto';

export const LIGHT_JOB_LIMIT_BYTES = 256 * 1024;
export const MEDIUM_JOB_LIMIT_BYTES = 1024 * 1024;

export function classifyJobSize(byteCount) {
  const bytes = Number(byteCount);
  if (!Number.isFinite(bytes) || bytes < 0) return 'large';
  if (bytes <= LIGHT_JOB_LIMIT_BYTES) return 'light';
  if (bytes <= MEDIUM_JOB_LIMIT_BYTES) return 'medium';
  return 'large';
}

export function canStartJob(jobClass, activeLightJobs, activeExclusiveJobs, maxLightJobs) {
  if (activeExclusiveJobs > 0) return false;
  if (activeLightJobs > 0) {
    return jobClass === 'light' && activeLightJobs < maxLightJobs;
  }
  return true;
}

export function workerResourceLimitsFor(byteCount) {
  const jobClass = classifyJobSize(byteCount);
  if (jobClass === 'light') {
    return {
      maxOldGenerationSizeMb: 96,
      maxYoungGenerationSizeMb: 16,
      stackSizeMb: 8
    };
  }
  if (jobClass === 'medium') {
    return {
      maxOldGenerationSizeMb: 160,
      maxYoungGenerationSizeMb: 24,
      stackSizeMb: 8
    };
  }
  return {
    maxOldGenerationSizeMb: 256,
    maxYoungGenerationSizeMb: 32,
    stackSizeMb: 8
  };
}

export function createRandomOutputFilename() {
  let digits = String(randomInt(1, 10));
  for (let index = 1; index < 20; index++) {
    digits += String(randomInt(0, 10));
  }
  return digits + '.txt';
}

export function parseMemoryGuardMb(value, fallback = 440) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(4096, Math.trunc(parsed)));
}
