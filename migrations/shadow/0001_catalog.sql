PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS sync_runs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('legacy','github')),
  source TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('running','complete','failed')),
  attempt_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL, completed_at TEXT,
  page_count INTEGER NOT NULL DEFAULT 0, public_count INTEGER NOT NULL DEFAULT 0,
  excluded_count INTEGER NOT NULL DEFAULT 0, fingerprint TEXT, error_code TEXT, retry_at TEXT
);
CREATE TABLE IF NOT EXISTS run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES sync_runs(id),
  event TEXT NOT NULL, event_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS repository_identities (
  github_id INTEGER PRIMARY KEY CHECK(github_id > 0), node_id TEXT NOT NULL UNIQUE,
  first_seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_entries (
  run_id TEXT NOT NULL REFERENCES sync_runs(id), github_id INTEGER NOT NULL,
  full_name TEXT NOT NULL COLLATE NOCASE, record_json TEXT NOT NULL CHECK(json_valid(record_json)),
  metadata_hash TEXT NOT NULL CHECK(length(metadata_hash)=64),
  semantic_hash TEXT NOT NULL CHECK(length(semantic_hash)=64),
  PRIMARY KEY(run_id,github_id), UNIQUE(run_id,full_name)
);
CREATE TABLE IF NOT EXISTS run_pages (
  run_id TEXT NOT NULL REFERENCES sync_runs(id), page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 100),
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), PRIMARY KEY(run_id,page)
);
CREATE TABLE IF NOT EXISTS run_reconciliation (
  run_id TEXT PRIMARY KEY REFERENCES sync_runs(id), report_json TEXT NOT NULL CHECK(json_valid(report_json))
);
CREATE TABLE IF NOT EXISTS repository_aliases (
  github_id INTEGER NOT NULL REFERENCES repository_identities(github_id), full_name TEXT NOT NULL COLLATE NOCASE,
  source_run TEXT NOT NULL REFERENCES sync_runs(id), observed_at TEXT NOT NULL,
  PRIMARY KEY(github_id,full_name)
);
CREATE TABLE IF NOT EXISTS discoveries (
  github_id INTEGER PRIMARY KEY REFERENCES repository_identities(github_id), source TEXT NOT NULL,
  starred_at TEXT, first_seen_at TEXT NOT NULL,
  personal_status TEXT NOT NULL DEFAULT 'Discovered' CHECK(personal_status='Discovered')
);
CREATE TABLE IF NOT EXISTS legacy_links (
  baseline_commit TEXT NOT NULL, path TEXT NOT NULL, line INTEGER NOT NULL, col INTEGER NOT NULL,
  github_id INTEGER NOT NULL REFERENCES repository_identities(github_id),
  role TEXT NOT NULL CHECK(role IN ('catalog_entry','supporting_link')),
  section TEXT, original_url TEXT NOT NULL, line_hash TEXT NOT NULL,
  PRIMARY KEY(baseline_commit,path,line,col)
);
CREATE TABLE IF NOT EXISTS visibility_restrictions (
  github_id INTEGER PRIMARY KEY REFERENCES repository_identities(github_id),
  reason TEXT NOT NULL CHECK(reason IN ('not_public','visibility_unverified')),
  observed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS page_cache (
  cache_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), saved_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS completed_runs ON sync_runs(kind,state,completed_at);
CREATE UNIQUE INDEX IF NOT EXISTS one_running_source ON sync_runs(source) WHERE kind='github' AND state='running';
CREATE INDEX IF NOT EXISTS legacy_repository ON legacy_links(github_id);
CREATE INDEX IF NOT EXISTS entries_by_identity ON run_entries(github_id,run_id);
CREATE VIEW IF NOT EXISTS eligible_shadow_entries AS
SELECT e.* FROM run_entries e JOIN sync_runs r ON r.id=e.run_id
WHERE r.state='complete' AND NOT EXISTS(SELECT 1 FROM visibility_restrictions v WHERE v.github_id=e.github_id);
