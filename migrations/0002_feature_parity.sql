CREATE TABLE IF NOT EXISTS post_config (
 post_id TEXT PRIMARY KEY REFERENCES posts(id),
 options TEXT NOT NULL DEFAULT '{}',
 delivery TEXT NOT NULL DEFAULT 'api' CHECK(delivery IN ('api','manual')),
 account_id TEXT,
 created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS post_config_delivery ON post_config(delivery);
