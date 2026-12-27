export const PASTE_LINK_DAILY_LIMIT = 10;
export const PASTE_LINK_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isDiscordUserId(value) {
  return /^\d{17,20}$/.test(String(value || ''));
}

export function quotaSnapshot(row, now = Date.now()) {
  if (!row) {
    return {
      limit: PASTE_LINK_DAILY_LIMIT,
      used: 0,
      remaining: PASTE_LINK_DAILY_LIMIT,
      resetAt: null,
      canGenerate: true
    };
  }

  const startedAt = Number(row.period_started_at);
  const periodExpired = !Number.isSafeInteger(startedAt) || now - startedAt >= PASTE_LINK_WINDOW_MS;
  const used = periodExpired
    ? 0
    : Math.max(0, Math.min(PASTE_LINK_DAILY_LIMIT, Number(row.used_count) || 0));
  const remaining = Math.max(0, PASTE_LINK_DAILY_LIMIT - used);

  return {
    limit: PASTE_LINK_DAILY_LIMIT,
    used,
    remaining,
    resetAt: periodExpired ? null : startedAt + PASTE_LINK_WINDOW_MS,
    canGenerate: remaining > 0
  };
}

export async function readPasteLinkQuota(database, discordUserId, now = Date.now()) {
  if (!database || !isDiscordUserId(discordUserId)) throw new TypeError('A valid quota database and Discord user ID are required.');
  const row = await database.prepare(
    'SELECT discord_user_id, period_started_at, used_count FROM paste_link_quota WHERE discord_user_id = ?1 LIMIT 1'
  ).bind(String(discordUserId)).first();
  return quotaSnapshot(row, now);
}

export async function consumePasteLinkQuota(database, discordUserId, now = Date.now()) {
  if (!database || !isDiscordUserId(discordUserId)) throw new TypeError('A valid quota database and Discord user ID are required.');
  return database.prepare(`
    INSERT INTO paste_link_quota (
      discord_user_id,
      period_started_at,
      used_count,
      created_at,
      updated_at
    ) VALUES (?1, ?2, 1, ?2, ?2)
    ON CONFLICT(discord_user_id) DO UPDATE SET
      period_started_at = CASE
        WHEN excluded.updated_at - paste_link_quota.period_started_at >= 86400000
          THEN excluded.updated_at
        ELSE paste_link_quota.period_started_at
      END,
      used_count = CASE
        WHEN excluded.updated_at - paste_link_quota.period_started_at >= 86400000 THEN 1
        ELSE paste_link_quota.used_count + 1
      END,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at - paste_link_quota.period_started_at >= 86400000
      OR paste_link_quota.used_count < 10
    RETURNING discord_user_id, period_started_at, used_count
  `).bind(String(discordUserId), now).first();
}
