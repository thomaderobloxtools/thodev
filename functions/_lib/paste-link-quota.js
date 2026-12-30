export const PASTE_LINK_HISTORY_LIMIT = 100;

export function isDiscordUserId(value) {
  return /^\d{17,20}$/.test(String(value || ''));
}

const pasteLinkHistorySchemaReady = new WeakMap();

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
        'CREATE INDEX IF NOT EXISTS idx_paste_link_history_user_hash ON paste_link_history(discord_user_id, content_sha256, created_at DESC)'
      ];
      for (const sql of statements) await database.prepare(sql).run();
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

export function quotaSnapshot(usedCount) {
  const used = Math.max(0, Math.min(PASTE_LINK_HISTORY_LIMIT, Number(usedCount) || 0));
  const remaining = Math.max(0, PASTE_LINK_HISTORY_LIMIT - used);
  return {
    limit: PASTE_LINK_HISTORY_LIMIT,
    used,
    remaining,
    resetAt: null,
    canGenerate: remaining > 0
  };
}

export async function readPasteLinkQuota(database, discordUserId) {
  if (!database || !isDiscordUserId(discordUserId)) {
    throw new TypeError('A valid quota database and Discord user ID are required.');
  }
  await ensurePasteLinkHistorySchema(database);
  const row = await database.prepare(
    'SELECT COUNT(*) AS used_count FROM paste_link_history WHERE discord_user_id = ?1'
  ).bind(String(discordUserId)).first();
  return quotaSnapshot(Number(row && row.used_count) || 0);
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
