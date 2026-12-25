export function formatOutputSize(byteCount) {
  const bytes = Number(byteCount);
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes >= 1_000_000) return (bytes / 1_000_000).toFixed(2) + ' MB';
  if (bytes >= 1_000) return (bytes / 1_000).toFixed(2) + ' KB';
  return Math.floor(bytes) + ' B';
}
