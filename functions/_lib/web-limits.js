export const HARD_MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_SOURCE_BYTES = HARD_MAX_SOURCE_BYTES;

export function getMaxSourceBytes(env = {}) {
  const configured = Number(env.TDEV_WEB_MAX_SOURCE_BYTES);
  if (!Number.isSafeInteger(configured)) return DEFAULT_MAX_SOURCE_BYTES;
  return Math.min(HARD_MAX_SOURCE_BYTES, Math.max(32 * 1024, configured));
}
