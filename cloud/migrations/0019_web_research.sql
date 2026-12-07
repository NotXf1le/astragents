-- Staging only: apply after the 0.5 readiness and migration gates are updated.
CREATE TABLE web_research_jobs (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 request_key TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('QUEUED','RUNNING','COMPLETE','PARTIAL','FAILED','CANCELLED')),
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 snapshot TEXT NOT NULL CHECK(json_valid(snapshot) AND length(snapshot)<=100000),
 model_calls INTEGER NOT NULL DEFAULT 0 CHECK(model_calls>=0),
 max_model_calls INTEGER NOT NULL CHECK(max_model_calls BETWEEN 1 AND 32),
 lease_owner TEXT,
 lease_until INTEGER,
 generation INTEGER NOT NULL DEFAULT 0 CHECK(generation>=0),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(user_id,request_key),
 CHECK(model_calls<=max_model_calls),
 CHECK((lease_owner IS NULL)=(lease_until IS NULL))
);
CREATE INDEX web_research_jobs_ready ON web_research_jobs(phase,lease_until,created_at,id);
