CREATE TABLE IF NOT EXISTS catalog_versions (
  snapshot_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('catalog','sample')), state TEXT NOT NULL CHECK(state IN ('building','ready')),
  source_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, expected_count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS catalog_rows (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot_id TEXT NOT NULL REFERENCES catalog_versions(snapshot_id), repository_id INTEGER NOT NULL,
  name TEXT NOT NULL, short_name TEXT NOT NULL, description TEXT NOT NULL, language TEXT, topics_json TEXT NOT NULL,
  stars INTEGER, discovered_at INTEGER, updated_at INTEGER, archived INTEGER, record_json TEXT NOT NULL, record_hash TEXT NOT NULL,
  UNIQUE(snapshot_id,repository_id)
);
CREATE INDEX IF NOT EXISTS catalog_snapshot_rows ON catalog_rows(snapshot_id,repository_id);
CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(name,description,topics,tokenize='unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS catalog_revocations (repository_id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS catalog_head (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, epoch INTEGER NOT NULL, snapshot_id TEXT);
INSERT INTO catalog_head(id,revision,epoch,snapshot_id) VALUES(1,0,0,NULL) ON CONFLICT DO NOTHING;
