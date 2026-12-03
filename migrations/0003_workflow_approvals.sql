-- Additive, owner-approved deployment only. Existing workflows do not depend on this table.
CREATE TABLE IF NOT EXISTS workflow_approvals (
 id TEXT PRIMARY KEY,
 workflow_id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 media_id TEXT NOT NULL,
 workflow_json TEXT NOT NULL,
 media_json TEXT NOT NULL,
 preview_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected')),
 created INTEGER NOT NULL,
 resolved INTEGER,
 run_id TEXT,
 result_json TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS workflow_pending_approval ON workflow_approvals(workflow_id,media_id) WHERE state='pending';
CREATE INDEX IF NOT EXISTS workflow_approval_state ON workflow_approvals(state,created DESC,id);
