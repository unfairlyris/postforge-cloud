-- Additive AI usage reservations; owner-approved migration only.
CREATE TABLE IF NOT EXISTS ai_usage (
 id TEXT PRIMARY KEY,
 fingerprint TEXT NOT NULL,
 provider TEXT NOT NULL,
 model TEXT NOT NULL,
 day TEXT NOT NULL,
 month TEXT NOT NULL,
 created INTEGER NOT NULL,
 updated INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('reserved','succeeded','failed','unknown')),
 reserved_tokens INTEGER NOT NULL,
 reserved_micros INTEGER NOT NULL,
 tokens INTEGER NOT NULL,
 micros INTEGER NOT NULL,
 input_tokens INTEGER,
 output_tokens INTEGER,
 reason TEXT,
 result_json TEXT
);
CREATE INDEX IF NOT EXISTS ai_usage_day ON ai_usage(day);
CREATE INDEX IF NOT EXISTS ai_usage_month ON ai_usage(month);
