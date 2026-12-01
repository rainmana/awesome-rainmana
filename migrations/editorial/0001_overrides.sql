CREATE TABLE IF NOT EXISTS override_heads (
  repository_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0), write_id TEXT NOT NULL UNIQUE,
  ontology_version TEXT NOT NULL, ontology_hash TEXT NOT NULL,
  includes_json TEXT NOT NULL CHECK(json_valid(includes_json)), excludes_json TEXT NOT NULL CHECK(json_valid(excludes_json)),
  actor TEXT NOT NULL, changed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS override_history (
  write_id TEXT PRIMARY KEY, repository_id INTEGER NOT NULL, revision INTEGER NOT NULL,
  ontology_version TEXT NOT NULL, ontology_hash TEXT NOT NULL,
  includes_json TEXT NOT NULL CHECK(json_valid(includes_json)), excludes_json TEXT NOT NULL CHECK(json_valid(excludes_json)),
  actor TEXT NOT NULL, changed_at TEXT NOT NULL, UNIQUE(repository_id,revision)
);
