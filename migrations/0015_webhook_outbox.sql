-- Local immutable source events and bounded signed delivery outbox. No network trigger.
CREATE TABLE webhook_subscriptions (id TEXT PRIMARY KEY,destination_id TEXT NOT NULL,events_json TEXT NOT NULL,sealed_secret TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),revision INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL);
CREATE TABLE webhook_events (id TEXT PRIMARY KEY,kind TEXT NOT NULL,request_id TEXT NOT NULL,occurred_at INTEGER NOT NULL,expected INTEGER NOT NULL,queued INTEGER NOT NULL);
CREATE TABLE webhook_deliveries (id TEXT PRIMARY KEY,event_id TEXT NOT NULL REFERENCES webhook_events(id),subscription_id TEXT NOT NULL REFERENCES webhook_subscriptions(id),revision INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','sending','sent','unknown','dead_letter','cancelled')),created INTEGER NOT NULL,updated INTEGER NOT NULL,next_try INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,lease TEXT,reason TEXT,UNIQUE(event_id,subscription_id));
CREATE INDEX webhook_deliveries_created ON webhook_deliveries(created);
CREATE INDEX webhook_deliveries_state ON webhook_deliveries(state,next_try);
CREATE TABLE webhook_attempts(delivery_id TEXT NOT NULL REFERENCES webhook_deliveries(id),attempt INTEGER NOT NULL,created INTEGER NOT NULL,state TEXT NOT NULL,PRIMARY KEY(delivery_id,attempt));
CREATE INDEX webhook_attempts_created ON webhook_attempts(created);
CREATE TRIGGER webhook_external_insert AFTER INSERT ON external_requests 
BEGIN
 INSERT INTO webhook_events(id,kind,request_id,occurred_at,expected,queued)
 SELECT NEW.id||':'||NEW.state,CASE WHEN NEW.kind='draft' THEN 'draft.created' ELSE 'schedule.requested' END,NEW.id,NEW.created,COUNT(*),0 FROM webhook_subscriptions s
 WHERE s.enabled=1 AND EXISTS(SELECT 1 FROM json_each(s.events_json) WHERE value=CASE WHEN NEW.kind='draft' THEN 'draft.created' ELSE 'schedule.requested' END) HAVING COUNT(*)>0;
 INSERT INTO webhook_deliveries(id,event_id,subscription_id,revision,state,created,updated,next_try)
 SELECT NEW.id||':'||NEW.state||':'||s.id,NEW.id||':'||NEW.state,s.id,s.revision,'pending',NEW.created,NEW.created,NEW.created FROM webhook_subscriptions s
 WHERE s.enabled=1 AND EXISTS(SELECT 1 FROM json_each(s.events_json) WHERE value=CASE WHEN NEW.kind='draft' THEN 'draft.created' ELSE 'schedule.requested' END)
 ORDER BY s.id LIMIT MAX(0,MIN(4000-(SELECT COUNT(*) FROM webhook_deliveries),1000-(SELECT COUNT(*) FROM webhook_deliveries WHERE created>NEW.created-86400)));
 UPDATE webhook_events SET queued=(SELECT COUNT(*) FROM webhook_deliveries WHERE event_id=webhook_events.id) WHERE id=NEW.id||':'||NEW.state;
END;
CREATE TRIGGER webhook_external_update AFTER UPDATE ON external_requests WHEN OLD.state='pending' AND NEW.state IN ('scheduled','rejected')
BEGIN
 INSERT INTO webhook_events(id,kind,request_id,occurred_at,expected,queued)
 SELECT NEW.id||':'||NEW.state,CASE WHEN NEW.state='scheduled' THEN 'schedule.approved' ELSE 'schedule.rejected' END,NEW.id,NEW.reviewed_at,COUNT(*),0 FROM webhook_subscriptions s
 WHERE s.enabled=1 AND EXISTS(SELECT 1 FROM json_each(s.events_json) WHERE value=CASE WHEN NEW.state='scheduled' THEN 'schedule.approved' ELSE 'schedule.rejected' END) HAVING COUNT(*)>0;
 INSERT INTO webhook_deliveries(id,event_id,subscription_id,revision,state,created,updated,next_try)
 SELECT NEW.id||':'||NEW.state||':'||s.id,NEW.id||':'||NEW.state,s.id,s.revision,'pending',NEW.reviewed_at,NEW.reviewed_at,NEW.reviewed_at FROM webhook_subscriptions s
 WHERE s.enabled=1 AND EXISTS(SELECT 1 FROM json_each(s.events_json) WHERE value=CASE WHEN NEW.state='scheduled' THEN 'schedule.approved' ELSE 'schedule.rejected' END)
 ORDER BY s.id LIMIT MAX(0,MIN(4000-(SELECT COUNT(*) FROM webhook_deliveries),1000-(SELECT COUNT(*) FROM webhook_deliveries WHERE created>NEW.reviewed_at-86400)));
 UPDATE webhook_events SET queued=(SELECT COUNT(*) FROM webhook_deliveries WHERE event_id=webhook_events.id) WHERE id=NEW.id||':'||NEW.state;
END;
