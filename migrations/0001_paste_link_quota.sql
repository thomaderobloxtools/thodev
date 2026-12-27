CREATE TABLE IF NOT EXISTS paste_link_quota (
  discord_user_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(discord_user_id) BETWEEN 17 AND 20),
  period_started_at INTEGER NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0
    CHECK (used_count BETWEEN 0 AND 10),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_paste_link_quota_updated_at
  ON paste_link_quota(updated_at);

-- Raw-link history stores metadata and a SHA-256 fingerprint, never the script body.
CREATE TABLE IF NOT EXISTS paste_link_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_user_id TEXT NOT NULL
    CHECK (length(discord_user_id) BETWEEN 17 AND 20),
  paste_id TEXT NOT NULL,
  raw_url TEXT NOT NULL,
  title TEXT NOT NULL,
  content_sha256 TEXT NOT NULL
    CHECK (length(content_sha256) = 64),
  created_at INTEGER NOT NULL,
  UNIQUE (discord_user_id, paste_id)
);

CREATE INDEX IF NOT EXISTS idx_paste_link_history_user_created
  ON paste_link_history(discord_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_paste_link_history_user_hash
  ON paste_link_history(discord_user_id, content_sha256, created_at DESC);
