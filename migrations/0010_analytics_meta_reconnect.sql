-- Invalidate snapshots and in-flight reservations when Meta credentials change.
CREATE TRIGGER analytics_meta_reconnect AFTER UPDATE OF value ON oauth
 WHEN OLD.value!=NEW.value AND OLD.key LIKE 'meta:%'
 BEGIN
 UPDATE analytics_snapshots SET data_json=NULL,channel_id=NULL,remote_id='',start_date='',end_date='',fetched_at=NULL,state='failed',reason='disconnected'
 WHERE platform IN ('facebook','instagram') AND OLD.key='meta:'||platform||':'||account_id;
 END;
