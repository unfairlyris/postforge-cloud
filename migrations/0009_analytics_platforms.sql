-- Expand the single snapshot registry; preserve every row and accounting tombstone.
-- Apply only with the normal D1 migration runner, after an authorized backup.
DROP TRIGGER IF EXISTS analytics_disconnect;
CREATE TABLE analytics_snapshots_v9 (
 id TEXT PRIMARY KEY, platform TEXT NOT NULL CHECK(platform IN ('youtube','instagram','facebook','tiktok')),
 account_id TEXT NOT NULL, channel_id TEXT, scope TEXT NOT NULL CHECK(scope IN ('lifetime','channel','video')),
 remote_id TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL DEFAULT '', end_date TEXT NOT NULL DEFAULT '',
 created INTEGER NOT NULL, fetched_at INTEGER, state TEXT NOT NULL CHECK(state IN ('reserved','ready','failed')),
 data_json TEXT, reason TEXT
);
INSERT INTO analytics_snapshots_v9(id,platform,account_id,channel_id,scope,remote_id,start_date,end_date,created,fetched_at,state,data_json,reason)
 SELECT id,platform,account_id,channel_id,scope,remote_id,start_date,end_date,created,fetched_at,state,data_json,reason FROM analytics_snapshots;
DROP TABLE analytics_snapshots;
ALTER TABLE analytics_snapshots_v9 RENAME TO analytics_snapshots;
CREATE INDEX analytics_platform_lookup ON analytics_snapshots(platform,account_id,scope,remote_id,start_date,end_date,created DESC);
CREATE INDEX analytics_created ON analytics_snapshots(created);
CREATE TRIGGER analytics_disconnect AFTER DELETE ON oauth
 BEGIN
 UPDATE analytics_snapshots SET data_json=NULL,channel_id=NULL,remote_id='',start_date='',end_date='',fetched_at=NULL,state='failed',reason='disconnected'
 WHERE OLD.key=CASE
  WHEN platform='youtube' AND account_id='legacy' THEN 'youtube'
  WHEN platform='youtube' THEN 'youtube:'||account_id
  WHEN platform IN ('facebook','instagram') THEN 'meta:'||platform||':'||account_id
  WHEN platform='tiktok' THEN 'tiktok:'||account_id
 END;
 END;
