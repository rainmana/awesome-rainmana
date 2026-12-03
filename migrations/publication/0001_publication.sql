CREATE TABLE IF NOT EXISTS public_candidates (
  snapshot_id TEXT PRIMARY KEY, header_json TEXT NOT NULL, manifest_json TEXT NOT NULL, manifest_hash TEXT NOT NULL,
  expected_count INTEGER NOT NULL CHECK(expected_count>0), expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('building','ready'))
);
CREATE TABLE IF NOT EXISTS public_candidate_rows (
  snapshot_id TEXT NOT NULL REFERENCES public_candidates(snapshot_id), repository_id INTEGER NOT NULL, record_json TEXT NOT NULL,
  PRIMARY KEY(snapshot_id,repository_id)
);
CREATE TABLE IF NOT EXISTS public_revocations (repository_id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS eligibility_epoch (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
INSERT INTO eligibility_epoch(id,revision) VALUES(1,0) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS simulated_targets (
  snapshot_id TEXT NOT NULL REFERENCES public_candidates(snapshot_id), target TEXT NOT NULL CHECK(target IN ('github_dry_run','website_dry_run')),
  state TEXT NOT NULL CHECK(state IN ('verified','failed')), manifest_hash TEXT NOT NULL,
  PRIMARY KEY(snapshot_id,target)
);
CREATE TABLE IF NOT EXISTS local_publication_head (
  id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, snapshot_id TEXT REFERENCES public_candidates(snapshot_id)
);
INSERT INTO local_publication_head(id,revision,snapshot_id) VALUES(1,0,NULL) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS local_release_events (
  revision INTEGER PRIMARY KEY, snapshot_id TEXT NOT NULL, previous_snapshot_id TEXT, event_at TEXT NOT NULL
);
