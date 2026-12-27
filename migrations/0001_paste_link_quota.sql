CREATE TABLE IF NOT EXISTS paste_link_quota (
  discord_user_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(discord_user_id) BETWEEN 17 AND 20),
  period_started_at INTEGER NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0
    CHECK (used_count BETWEEN 0 AND 10),
  bonus_refill_granted_at INTEGER,
  bonus_refill_used_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (bonus_refill_used_at IS NULL OR bonus_refill_granted_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_paste_link_quota_updated_at
  ON paste_link_quota(updated_at);
