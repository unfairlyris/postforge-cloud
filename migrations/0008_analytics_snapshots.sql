-- Owner-only, bounded YouTube API snapshots; no tokens or raw responses.
CREATE TABLE IF NOT EXISTS analytics_snapshots (
 id TEXT PRIMARY KEY, platform TEXT NOT NULL CHECK(platform='youtube'),
 account_id TEXT NOT NULL, channel_id TEXT, scope TEXT NOT NULL CHECK(scope IN ('lifetime','channel','video')),
 remote_id TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL DEFAULT '', end_date TEXT NOT NULL DEFAULT '',
 created INTEGER NOT NULL, fetched_at INTEGER, state TEXT NOT NULL CHECK(state IN ('reserved','ready','failed')),
 data_json TEXT, reason TEXT
);
CREATE INDEX IF NOT EXISTS analytics_lookup ON analytics_snapshots(account_id,scope,remote_id,start_date,end_date,created DESC);
CREATE INDEX IF NOT EXISTS analytics_created ON analytics_snapshots(created);
CREATE TRIGGER IF NOT EXISTS analytics_disconnect AFTER DELETE ON oauth
 WHEN OLD.key='youtube' OR OLD.key LIKE 'youtube:%'
 BEGIN
 UPDATE analytics_snapshots SET data_json=NULL,channel_id=NULL,remote_id='',start_date='',end_date='',fetched_at=NULL,state='failed',reason='disconnected' WHERE account_id=CASE WHEN OLD.key='youtube' THEN 'legacy' ELSE substr(OLD.key,9) END;
 END;
