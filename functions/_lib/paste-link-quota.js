export const PASTE_LINK_DAILY_LIMIT = 20;
export const PASTE_LINK_DAY_MS = 24 * 60 * 60 * 1000;
export const PASTE_LINK_TIME_ZONE_OFFSET_MS = 7 * 60 * 60 * 1000;
export function getPasteLinkQuotaPeriod(now = Date.now()) {
  const timestamp = Number(now);
  if (!Number.isFinite(timestamp)) throw new TypeError('A valid quota timestamp is required.');
  const localTimestamp = timestamp + PASTE_LINK_TIME_ZONE_OFFSET_MS;
  const localDayStart = Math.floor(localTimestamp / PASTE_LINK_DAY_MS) * PASTE_LINK_DAY_MS;
  const periodStartedAt = localDayStart - PASTE_LINK_TIME_ZONE_OFFSET_MS;
  return { periodStartedAt, resetAt: periodStartedAt + PASTE_LINK_DAY_MS };
}
export function isDiscordUserId(value) { return /^\d{17,20}$/.test(String(value || '')); }
export function quotaSnapshot(row, now = Date.now()) {
  const period = getPasteLinkQuotaPeriod(now);
  if (!row) return { limit: PASTE_LINK_DAILY_LIMIT, used: 0, remaining: PASTE_LINK_DAILY_LIMIT, resetAt: period.resetAt, canGenerate: true };
  const startedAt = Number(row.period_started_at);
  const periodExpired = !Number.isSafeInteger(startedAt) || startedAt < period.periodStartedAt || startedAt >= period.resetAt;
  const used = periodExpired ? 0 : Math.max(0, Math.min(PASTE_LINK_DAILY_LIMIT, Number(row.used_count) || 0));
  const remaining = Math.max(0, PASTE_LINK_DAILY_LIMIT - used);
  return { limit: PASTE_LINK_DAILY_LIMIT, used, remaining, resetAt: period.resetAt, canGenerate: remaining > 0 };
}
export async function readPasteLinkQuota(database, discordUserId, now = Date.now()) {
  if (!database || !isDiscordUserId(discordUserId)) throw new TypeError('A valid quota database and Discord user ID are required.');
  const row = await database.prepare('SELECT discord_user_id, period_started_at, used_count FROM paste_link_quota WHERE discord_user_id = ?1 LIMIT 1').bind(String(discordUserId)).first();
  return quotaSnapshot(row, now);
}
export async function consumePasteLinkQuota(database, discordUserId, now = Date.now()) {
  if (!database || !isDiscordUserId(discordUserId)) throw new TypeError('A valid quota database and Discord user ID are required.');
  const period = getPasteLinkQuotaPeriod(now);
  return database.prepare(`
    INSERT INTO paste_link_quota (discord_user_id, period_started_at, used_count, created_at, updated_at)
    VALUES (?1, ?2, 1, ?3, ?3)
    ON CONFLICT(discord_user_id) DO UPDATE SET
      period_started_at = CASE WHEN excluded.period_started_at > paste_link_quota.period_started_at THEN excluded.period_started_at ELSE paste_link_quota.period_started_at END,
      used_count = CASE WHEN excluded.period_started_at > paste_link_quota.period_started_at THEN 1 ELSE paste_link_quota.used_count + 1 END,
      updated_at = excluded.updated_at
    WHERE excluded.period_started_at > paste_link_quota.period_started_at OR paste_link_quota.used_count < ${PASTE_LINK_DAILY_LIMIT}
    RETURNING discord_user_id, period_started_at, used_count
  `).bind(String(discordUserId), period.periodStartedAt, now).first();
}
const pasteLinkHistorySchemaReady = new WeakMap();
export async function ensurePasteLinkHistorySchema(database) {
  if (!database || typeof database.prepare !== 'function') throw new TypeError('A valid D1 database is required to initialize raw-link history.');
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
        `CREATE INDEX IF NOT EXISTS idx_paste_link_history_user_created ON paste_link_history(discord_user_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_paste_link_history_user_hash ON paste_link_history(discord_user_id, content_sha256, created_at DESC)`
      ];
      for (const sql of statements) await database.prepare(sql).run();
      return true;
    })();
    pasteLinkHistorySchemaReady.set(database, initialization);
  }
  try { return await initialization; } catch (error) { pasteLinkHistorySchemaReady.delete(database); throw error; }
}
