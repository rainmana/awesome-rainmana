CREATE TABLE IF NOT EXISTS enrichment_policy (
  id INTEGER PRIMARY KEY CHECK(id=1), policy_hash TEXT NOT NULL, policy_json TEXT NOT NULL,
  accounting_hold INTEGER NOT NULL DEFAULT 0 CHECK(accounting_hold IN (0,1))
);
CREATE TABLE IF NOT EXISTS enrichment_restrictions (repository_id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS description_targets (
  repository_id INTEGER PRIMARY KEY, job_key TEXT NOT NULL, source_observed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS description_jobs (
  job_key TEXT PRIMARY KEY, repository_id INTEGER NOT NULL, evidence_json TEXT NOT NULL, recipe_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','leased','retry_wait','complete','failed','blocked','stale')),
  attempts INTEGER NOT NULL DEFAULT 0, available_at TEXT NOT NULL, lease_id TEXT, lease_until TEXT, error_code TEXT
);
CREATE TABLE IF NOT EXISTS enrichment_attempts (
  lease_id TEXT PRIMARY KEY, job_key TEXT NOT NULL REFERENCES description_jobs(job_key),
  reserved_at TEXT NOT NULL, lease_until TEXT NOT NULL, reserved_micros INTEGER NOT NULL CHECK(reserved_micros>=0),
  charged_micros INTEGER NOT NULL CHECK(charged_micros>=0),
  state TEXT NOT NULL CHECK(state IN ('reserved','dispatched','uncertain','settled','released')),
  input_tokens INTEGER, output_tokens INTEGER, settled_at TEXT
);
CREATE INDEX IF NOT EXISTS enrichment_attempts_time ON enrichment_attempts(reserved_at);
CREATE INDEX IF NOT EXISTS enrichment_attempts_state ON enrichment_attempts(state);
CREATE TABLE IF NOT EXISTS description_revisions (
  id TEXT PRIMARY KEY, repository_id INTEGER NOT NULL, job_key TEXT NOT NULL UNIQUE REFERENCES description_jobs(job_key),
  draft_json TEXT NOT NULL, evidence_json TEXT NOT NULL, usage_json TEXT NOT NULL, accepted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS description_current (
  repository_id INTEGER PRIMARY KEY, revision_id TEXT NOT NULL REFERENCES description_revisions(id)
);
