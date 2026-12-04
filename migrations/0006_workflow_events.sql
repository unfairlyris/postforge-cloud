-- Additive transactional delivery outbox. Apply only with owner authorization.
-- One delivery per trusted transition type/media/workflow; no historical backfill.
CREATE TABLE IF NOT EXISTS workflow_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 event_type TEXT NOT NULL CHECK(event_type IN ('media_uploaded','media_approved','agent_receipt')),
 media_id TEXT NOT NULL,
 workflow_id TEXT NOT NULL,
 workflow_json TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','dispatched','skipped','failed')),
 created INTEGER NOT NULL,
 updated INTEGER NOT NULL,
 next_try INTEGER NOT NULL,
 job_id TEXT,
 reason TEXT,
 UNIQUE(event_type,media_id,workflow_id)
);
CREATE INDEX IF NOT EXISTS workflow_events_due ON workflow_events(state,next_try,id);
CREATE TRIGGER IF NOT EXISTS workflow_media_transition AFTER UPDATE OF state ON media
WHEN (OLD.state='uploading' AND NEW.state='review') OR (OLD.state='review' AND NEW.state='approved')
BEGIN
 INSERT OR IGNORE INTO workflow_events(event_type,media_id,workflow_id,workflow_json,created,updated,next_try)
 SELECT json_extract(s.value,'$.trigger'),NEW.id,substr(s.key,17),s.value,unixepoch(),unixepoch(),unixepoch()
 FROM settings s
 WHERE s.key LIKE 'studio:workflow:%' AND CASE WHEN json_valid(s.value) THEN
 json_extract(s.value,'$.enabled')=1 AND
 ((OLD.state='review' AND NEW.state='approved' AND json_extract(s.value,'$.trigger')='media_approved')
 OR (OLD.state='uploading' AND NEW.state='review' AND
 (json_extract(s.value,'$.trigger')='media_uploaded' OR
 (json_extract(s.value,'$.trigger')='agent_receipt' AND NEW.source='openshorts' AND NEW.source_ref LIKE 'agent:%'))))
 ELSE 0 END;
END;
