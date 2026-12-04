-- Invalidate TikTok snapshots on token replacement (including rotation), retaining throttle evidence.
CREATE TRIGGER analytics_tiktok_reconnect AFTER UPDATE OF value ON oauth
 WHEN OLD.value!=NEW.value AND OLD.key LIKE 'tiktok:%'
 BEGIN
 UPDATE analytics_snapshots SET data_json=NULL,channel_id=NULL,remote_id='',start_date='',end_date='',fetched_at=NULL,state='failed',reason='disconnected'
 WHERE platform='tiktok' AND OLD.key='tiktok:'||account_id;
 END;
