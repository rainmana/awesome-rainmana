CREATE TABLE IF NOT EXISTS admin_forms (
  token_hash TEXT PRIMARY KEY, actor TEXT NOT NULL, session_hash TEXT NOT NULL,
  repository_id INTEGER NOT NULL, review_id TEXT NOT NULL, expected_revision INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS admin_previews (
  preview_id TEXT PRIMARY KEY, actor TEXT NOT NULL, session_hash TEXT NOT NULL,
  repository_id INTEGER NOT NULL, review_id TEXT NOT NULL, expected_revision INTEGER NOT NULL,
  command_json TEXT NOT NULL CHECK(json_valid(command_json)), context_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL, event_id TEXT
);
CREATE TABLE IF NOT EXISTS admin_decision_events (
  event_id TEXT PRIMARY KEY, repository_id INTEGER NOT NULL, revision INTEGER NOT NULL,
  event_json TEXT NOT NULL CHECK(json_valid(event_json)), UNIQUE(repository_id,revision)
);
CREATE TABLE IF NOT EXISTS admin_decision_heads (
  repository_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, event_id TEXT NOT NULL REFERENCES admin_decision_events(event_id)
);
CREATE TABLE IF NOT EXISTS admin_rate_limits (
  actor TEXT PRIMARY KEY, window INTEGER NOT NULL, hits INTEGER NOT NULL
);
