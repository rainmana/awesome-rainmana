CREATE TABLE IF NOT EXISTS classification_targets (
  repository_id INTEGER PRIMARY KEY, target_key TEXT NOT NULL, input_hash TEXT NOT NULL,
  ontology_hash TEXT NOT NULL, recipe_json TEXT NOT NULL CHECK(json_valid(recipe_json))
);
CREATE TABLE IF NOT EXISTS classification_revisions (
  id TEXT PRIMARY KEY, repository_id INTEGER NOT NULL, target_key TEXT NOT NULL,
  proposal_json TEXT NOT NULL CHECK(json_valid(proposal_json)), accepted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS classification_current (
  repository_id INTEGER PRIMARY KEY, revision_id TEXT NOT NULL REFERENCES classification_revisions(id)
);
CREATE INDEX IF NOT EXISTS classification_history ON classification_revisions(repository_id,accepted_at);
