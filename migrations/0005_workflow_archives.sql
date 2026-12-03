-- Additive archive markers. Original records are retained for replay/evidence.
CREATE TABLE IF NOT EXISTS workflow_archives (
 kind TEXT NOT NULL CHECK(kind IN ('jobs','approvals')),
 record_id TEXT NOT NULL,
 archived_at INTEGER NOT NULL,
 PRIMARY KEY(kind,record_id)
);
