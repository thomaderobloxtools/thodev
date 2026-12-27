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
      bonusRefillAvailable: false,
      bonusRefillUsed: false,
      canGenerate: true
    };
  }

  const startedAt = Number(row.period_started_at);
  const periodExpired = !Number.isSafeInteger(startedAt) || now - startedAt >= PASTE_LINK_WINDOW_MS;
  const used = periodExpired
    ? 0
    : Math.max(0, Math.min(PASTE_LINK_DAILY_LIMIT, Number(row.used_count) || 0));
  const bonusRefillAvailable = Number.isSafeInteger(Number(row.bonus_refill_granted_at)) &&
    row.bonus_refill_granted_at !== null &&
    row.bonus_refill_used_at === null;
  const bonusRefillUsed = row.bonus_refill_used_at !== null;
  const remaining = Math.max(0, PASTE_LINK_DAILY_LIMIT - used);
  return {
    limit: PASTE_LINK_DAILY_LIMIT,
    used,
    remaining,
    resetAt: periodExpired ? null : startedAt + PASTE_LINK_WINDOW_MS,
    bonusRefillAvailable,
    bonusRefillUsed,
    canGenerate: remaining > 0 || bonusRefillAvailable
  };
}

export async function readPasteLinkQuota(database, discordUserId, now = Date.now()) {
  if (!database || !isDiscordUserId(discordUserId)) throw new TypeError('A valid quota database and Discord user ID are required.');
  const row = await database.prepare(
    'SELECT discord_user_id, period_started_at, used_count, bonus_refill_granted_at, bonus_refill_used_at FROM paste_link_quota WHERE discord_user_id = ?1 LIMIT 1'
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
        WHEN paste_link_quota.used_count >= 10
          AND paste_link_quota.bonus_refill_granted_at IS NOT NULL
          AND paste_link_quota.bonus_refill_used_at IS NULL
          THEN excluded.updated_at
        ELSE paste_link_quota.period_started_at
      END,
      used_count = CASE
        WHEN excluded.updated_at - paste_link_quota.period_started_at >= 86400000 THEN 1
        WHEN paste_link_quota.used_count < 10 THEN paste_link_quota.used_count + 1
        WHEN paste_link_quota.bonus_refill_granted_at IS NOT NULL
          AND paste_link_quota.bonus_refill_used_at IS NULL THEN 1
        ELSE paste_link_quota.used_count
      END,
      bonus_refill_used_at = CASE
        WHEN excluded.updated_at - paste_link_quota.period_started_at < 86400000
          AND paste_link_quota.used_count >= 10
          AND paste_link_quota.bonus_refill_granted_at IS NOT NULL
          AND paste_link_quota.bonus_refill_used_at IS NULL
          THEN excluded.updated_at
        ELSE paste_link_quota.bonus_refill_used_at
      END,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at - paste_link_quota.period_started_at >= 86400000
      OR paste_link_quota.used_count < 10
      OR (
        paste_link_quota.bonus_refill_granted_at IS NOT NULL
        AND paste_link_quota.bonus_refill_used_at IS NULL
      )
    RETURNING discord_user_id, period_started_at, used_count, bonus_refill_granted_at, bonus_refill_used_at
  `).bind(String(discordUserId), now).first();
}

export async function grantPasteLinkBonusRefill(database, discordUserId, now = Date.now()) {
  if (!database || !isDiscordUserId(discordUserId)) throw new TypeError('A valid quota database and Discord user ID are required.');
  return database.prepare(`
    INSERT INTO paste_link_quota (
      discord_user_id,
      period_started_at,
      used_count,
      bonus_refill_granted_at,
      created_at,
      updated_at
    ) VALUES (?1, ?2, 0, ?2, ?2, ?2)
    ON CONFLICT(discord_user_id) DO UPDATE SET
      bonus_refill_granted_at = COALESCE(paste_link_quota.bonus_refill_granted_at, excluded.bonus_refill_granted_at),
      updated_at = excluded.updated_at
    RETURNING discord_user_id, bonus_refill_granted_at, bonus_refill_used_at
  `).bind(String(discordUserId), now).first();
}
