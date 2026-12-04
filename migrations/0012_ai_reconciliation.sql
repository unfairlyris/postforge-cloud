-- Append one immutable owner attestation per existing usage ID. No refund or replay.
CREATE TABLE ai_usage_reconciliation (
 id TEXT PRIMARY KEY REFERENCES ai_usage(id),
 checked_at INTEGER NOT NULL,
 previous_state TEXT NOT NULL CHECK(previous_state IN ('reserved','unknown')),
 previous_updated INTEGER NOT NULL,
 previous_reason TEXT,
 previous_tokens INTEGER NOT NULL CHECK(previous_tokens>=0),
 previous_micros INTEGER NOT NULL CHECK(previous_micros>=0),
 observed_tokens INTEGER NOT NULL CHECK(observed_tokens BETWEEN 0 AND 200000000),
 observed_micros INTEGER NOT NULL CHECK(observed_micros BETWEEN 0 AND 200000000000),
 evidence_kind TEXT NOT NULL CHECK(evidence_kind IN ('provider_record','support_confirmation')),
 evidence_ref TEXT NOT NULL CHECK(length(evidence_ref) BETWEEN 1 AND 120)
);
CREATE TRIGGER ai_reconciliation_fence BEFORE INSERT ON ai_usage_reconciliation
 WHEN NOT EXISTS(SELECT 1 FROM ai_usage a WHERE a.id=NEW.id AND a.state=NEW.previous_state AND a.updated=NEW.previous_updated AND a.reason IS NEW.previous_reason AND a.tokens=NEW.previous_tokens AND a.micros=NEW.previous_micros AND (a.state='unknown' OR (a.state='reserved' AND a.updated<=NEW.checked_at-600)))
 BEGIN SELECT RAISE(ABORT,'AI ledger changed'); END;
CREATE TRIGGER ai_reconciliation_apply AFTER INSERT ON ai_usage_reconciliation
 BEGIN
 UPDATE ai_usage SET tokens=MAX(tokens,NEW.observed_tokens),micros=MAX(micros,NEW.observed_micros),reason=CASE WHEN state='reserved' THEN 'owner_stale_reserved' ELSE reason END,state='unknown',updated=NEW.checked_at WHERE id=NEW.id;
 END;
CREATE TRIGGER ai_reconciliation_no_update BEFORE UPDATE ON ai_usage_reconciliation
 BEGIN SELECT RAISE(ABORT,'AI reconciliation is immutable'); END;
CREATE TRIGGER ai_reconciliation_no_delete BEFORE DELETE ON ai_usage_reconciliation
 BEGIN SELECT RAISE(ABORT,'AI reconciliation is immutable'); END;
