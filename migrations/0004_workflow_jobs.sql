-- Additive manual queue; apply only with owner authorization.
CREATE TABLE IF NOT EXISTS workflow_jobs (
 id TEXT PRIMARY KEY,
 workflow_id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 media_id TEXT NOT NULL,
 workflow_json TEXT NOT NULL,
 media_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
 attempts INTEGER NOT NULL DEFAULT 0,
 retries INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL,
 updated INTEGER NOT NULL,
 next_try INTEGER NOT NULL,
 lease_until INTEGER NOT NULL DEFAULT 0,
 claim TEXT,
 error TEXT,
 run_id TEXT,
 result_json TEXT
);
CREATE INDEX IF NOT EXISTS workflow_jobs_due ON workflow_jobs(state,next_try,lease_until,created,id);
