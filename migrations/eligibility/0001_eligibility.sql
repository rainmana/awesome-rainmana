CREATE TABLE IF NOT EXISTS eligibility_observations (
  observation_id TEXT PRIMARY KEY, source_key TEXT NOT NULL, repository_id INTEGER NOT NULL, checked_at TEXT NOT NULL,
  observation_json TEXT NOT NULL CHECK(json_valid(observation_json))
);
CREATE TABLE IF NOT EXISTS eligibility_reviews (
  review_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, review_json TEXT NOT NULL CHECK(json_valid(review_json))
);
