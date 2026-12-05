-- Durable idempotency receipts; no publishing on external submission.
CREATE TABLE external_requests (
 id TEXT PRIMARY KEY,
 key_id TEXT NOT NULL,
 key_identity TEXT NOT NULL,
 request_key TEXT NOT NULL,
 digest TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('draft','schedule')),
 state TEXT NOT NULL CHECK(state IN ('created','pending','scheduled','rejected')),
 created INTEGER NOT NULL,
 reviewed_at INTEGER,
 draft_id TEXT,
 payload_json TEXT,
 UNIQUE(key_identity,request_key),
 CHECK((kind='draft' AND state='created' AND draft_id IS NOT NULL AND payload_json IS NULL) OR (kind='schedule' AND state IN ('pending','scheduled','rejected') AND draft_id IS NULL AND payload_json IS NOT NULL))
);
CREATE INDEX external_requests_created ON external_requests(created);
CREATE INDEX external_requests_key_created ON external_requests(key_identity,created);
CREATE INDEX external_requests_state_created ON external_requests(state,created);
CREATE TRIGGER external_request_identity_fence BEFORE UPDATE ON external_requests
 WHEN NEW.id IS NOT OLD.id OR NEW.key_id IS NOT OLD.key_id OR NEW.key_identity IS NOT OLD.key_identity OR NEW.request_key IS NOT OLD.request_key OR NEW.digest IS NOT OLD.digest OR NEW.kind IS NOT OLD.kind OR NEW.created IS NOT OLD.created OR NEW.draft_id IS NOT OLD.draft_id OR NEW.payload_json IS NOT OLD.payload_json OR OLD.state!='pending' OR NEW.state NOT IN ('scheduled','rejected')
 BEGIN SELECT RAISE(ABORT,'External request immutable'); END;
CREATE TRIGGER external_request_no_delete BEFORE DELETE ON external_requests
 BEGIN SELECT RAISE(ABORT,'External request identity retained'); END;
