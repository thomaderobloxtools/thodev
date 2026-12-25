import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export const TOS_VERSION = '2026-12-05';

function getStorePath() {
  const configuredDirectory = String(process.env.TDEV_DATA_DIR || '').trim();
  const directory = configuredDirectory
    ? resolve(configuredDirectory)
    : resolve(process.cwd(), 'data');
  return join(directory, 'tos-acceptances.json');
}

let cachedPath = null;
let cachedStatePromise = null;
let writeChain = Promise.resolve();

async function loadState() {
  const path = getStorePath();
  if (cachedPath === path && cachedStatePromise) return cachedStatePromise;

  cachedPath = path;
  cachedStatePromise = (async () => {
    try {
      const content = await readFile(path, 'utf8');
      const parsed = JSON.parse(content);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('The Terms of Service data file has an invalid format.');
      }

      const records = new Map();
      for (const [userId, record] of Object.entries(parsed)) {
        if (/^\d{17,20}$/.test(userId) && record && typeof record === 'object' &&
            typeof record.version === 'string' && typeof record.acceptedAt === 'string') {
          records.set(userId, {
            version: record.version,
            acceptedAt: record.acceptedAt
          });
        }
      }
      return records;
    } catch (error) {
      if (error?.code === 'ENOENT') return new Map();
      throw error;
    }
  })();
  return cachedStatePromise;
}

async function saveState(path, state) {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = path + '.' + randomUUID() + '.tmp';
  const serialized = JSON.stringify(Object.fromEntries(state), null, 2) + '\n';

  try {
    await writeFile(temporaryPath, serialized, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600
    });
    await rename(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function hasAcceptedTerms(userId) {
  const normalizedId = String(userId || '');
  if (!/^\d{17,20}$/.test(normalizedId)) return false;

  const state = await loadState();
  return state.get(normalizedId)?.version === TOS_VERSION;
}

export function recordTermsAcceptance(userId) {
  const normalizedId = String(userId || '');
  if (!/^\d{17,20}$/.test(normalizedId)) {
    return Promise.reject(new TypeError('A valid Discord user ID is required.'));
  }

  const operation = writeChain.then(async () => {
    const path = getStorePath();
    const state = await loadState();
    state.set(normalizedId, {
      version: TOS_VERSION,
      acceptedAt: new Date().toISOString()
    });
    await saveState(path, state);
  });

  writeChain = operation.catch(() => {});
  return operation;
}

export function revokeTermsAcceptance(userId) {
  const normalizedId = String(userId || '');
  if (!/^\d{17,20}$/.test(normalizedId)) {
    return Promise.reject(new TypeError('A valid Discord user ID is required.'));
  }

  const operation = writeChain.then(async () => {
    const path = getStorePath();
    const state = await loadState();
    if (!state.delete(normalizedId)) return;
    await saveState(path, state);
  });

  writeChain = operation.catch(() => {});
  return operation;
}
