export const PASTE_LINK_HISTORY_LIMIT = 100;
export const PASTE_LINK_DAILY_LIMIT = 20;

const DAY_MS = 24 * 60 * 60 * 1000;
const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

function getVietnamQuotaDayWindow(now = Date.now()) {
  const timestamp = Number(now);
  const safeTimestamp = Number.isFinite(timestamp) ? timestamp : Date.now();
  const localDate = new Date(safeTimestamp + VIETNAM_UTC_OFFSET_MS);
  const startAt = Date.UTC(
    localDate.getUTCFullYear(),
    localDate.getUTCMonth(),
    localDate.getUTCDate()
  ) - VIETNAM_UTC_OFFSET_MS;
  return { startAt, resetAt: startAt + DAY_MS };
}
const pasteLinkHistorySchemaReady = new WeakMap();

export function isDiscordUserId(value) {
  return /^\d{17,20}$/.test(String(value || ''));
}

export async function ensurePasteLinkHistorySchema(database) {
  if (!database || typeof database.prepare !== 'function') {
    throw new TypeError('A valid D1 database is required to initialize raw-link history.');
  }
  let initialization = pasteLinkHistorySchemaReady.get(database);
  if (!initialization) {
    initialization = (async () => {
      const statements = [
        `CREATE TABLE IF NOT EXISTS paste_link_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          discord_user_id TEXT NOT NULL CHECK (length(discord_user_id) BETWEEN 17 AND 20),
          paste_id TEXT NOT NULL,
          raw_url TEXT NOT NULL,
          title TEXT NOT NULL,
          content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
          created_at INTEGER NOT NULL,
          UNIQUE (discord_user_id, paste_id)
        )`,
        'CREATE INDEX IF NOT EXISTS idx_paste_link_history_user_created ON paste_link_history(discord_user_id, created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_paste_link_history_user_hash ON paste_link_history(discord_user_id, content_sha256, created_at DESC)',
        `CREATE TABLE IF NOT EXISTS paste_link_usage (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          discord_user_id TEXT NOT NULL CHECK (length(discord_user_id) BETWEEN 17 AND 20),
          paste_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (discord_user_id, paste_id)
        )`,
        'CREATE INDEX IF NOT EXISTS idx_paste_link_usage_user_created ON paste_link_usage(discord_user_id, created_at DESC)'
      ];
      for (const sql of statements) await database.prepare(sql).run();
      const quotaWindow = getVietnamQuotaDayWindow();
      await database.prepare(`
        INSERT OR IGNORE INTO paste_link_usage (discord_user_id, paste_id, created_at)
        SELECT discord_user_id, paste_id, created_at
        FROM paste_link_history
        WHERE created_at >= ?1
      `).bind(quotaWindow.startAt).run();
      return true;
    })();
    pasteLinkHistorySchemaReady.set(database, initialization);
  }
  try {
    return await initialization;
  } catch (error) {
    pasteLinkHistorySchemaReady.delete(database);
    throw error;
  }
}

export function quotaSnapshot(dailyUsedCount, historyUsedCount = 0, resetAt = 0) {
  const used = Math.max(0, Math.min(PASTE_LINK_DAILY_LIMIT, Number(dailyUsedCount) || 0));
  const remaining = Math.max(0, PASTE_LINK_DAILY_LIMIT - used);
  const historyUsed = Math.max(0, Math.min(PASTE_LINK_HISTORY_LIMIT, Number(historyUsedCount) || 0));
  const historyRemaining = Math.max(0, PASTE_LINK_HISTORY_LIMIT - historyUsed);
  const nextResetAt = Number(resetAt) || 0;
  return {
    limit: PASTE_LINK_DAILY_LIMIT,
    used,
    remaining,
    resetAt: nextResetAt > 0 ? nextResetAt : null,
    canGenerate: remaining > 0,
    history: {
      limit: PASTE_LINK_HISTORY_LIMIT,
      used: historyUsed,
      remaining: historyRemaining,
      canSave: historyRemaining > 0
    }
  };
}

export async function readPasteLinkQuota(database, discordUserId, now = Date.now()) {
  if (!database || !isDiscordUserId(discordUserId)) {
    throw new TypeError('A valid quota database and Discord user ID are required.');
  }
  await ensurePasteLinkHistorySchema(database);
  const userId = String(discordUserId);
  const quotaWindow = getVietnamQuotaDayWindow(now);
  const [usage, history] = await Promise.all([
    database.prepare(
      'SELECT COUNT(*) AS used_count FROM paste_link_usage WHERE discord_user_id = ?1 AND created_at >= ?2 AND created_at < ?3'
    ).bind(userId, quotaWindow.startAt, quotaWindow.resetAt).first(),
    database.prepare(
      'SELECT COUNT(*) AS used_count FROM paste_link_history WHERE discord_user_id = ?1'
    ).bind(userId).first()
  ]);
  return quotaSnapshot(
    Number(usage && usage.used_count) || 0,
    Number(history && history.used_count) || 0,
    quotaWindow.resetAt
  );
}

export async function insertPasteLinkUsageIfBelowLimit(database, discordUserId, pasteId, now = Date.now()) {
  if (!database || !isDiscordUserId(discordUserId)) {
    throw new TypeError('A valid quota database and Discord user ID are required.');
  }
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(String(pasteId || ''))) {
    throw new TypeError('A valid Pastefy ID is required.');
  }
  await ensurePasteLinkHistorySchema(database);
  const timestamp = Number(now);
  const quotaWindow = getVietnamQuotaDayWindow(timestamp);
  return database.prepare(`
    INSERT INTO paste_link_usage (discord_user_id, paste_id, created_at)
    SELECT ?1, ?2, ?3
    WHERE (
      SELECT COUNT(*) FROM paste_link_usage
      WHERE discord_user_id = ?1 AND created_at >= ?4 AND created_at < ?5
    ) < ?6
    RETURNING discord_user_id, paste_id, created_at
  `).bind(
    String(discordUserId),
    String(pasteId),
    timestamp,
    quotaWindow.startAt,
    quotaWindow.resetAt,
    PASTE_LINK_DAILY_LIMIT
  ).first();
}

export async function insertPasteLinkHistoryIfBelowLimit(
  database,
  discordUserId,
  pasteId,
  rawUrl,
  title,
  contentHash,
  now = Date.now()
) {
  if (!database || !isDiscordUserId(discordUserId)) {
    throw new TypeError('A valid quota database and Discord user ID are required.');
  }
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(String(pasteId || ''))) {
    throw new TypeError('A valid Pastefy ID is required.');
  }
  await ensurePasteLinkHistorySchema(database);
  return database.prepare(`
    INSERT INTO paste_link_history (
      discord_user_id, paste_id, raw_url, title, content_sha256, created_at
    )
    SELECT ?1, ?2, ?3, ?4, ?5, ?6
    WHERE (
      SELECT COUNT(*) FROM paste_link_history WHERE discord_user_id = ?1
    ) < ?7
    RETURNING discord_user_id, paste_id, raw_url, title, content_sha256, created_at
  `).bind(
    String(discordUserId),
    String(pasteId),
    String(rawUrl),
    String(title),
    String(contentHash),
    now,
    PASTE_LINK_HISTORY_LIMIT
  ).first();
}
