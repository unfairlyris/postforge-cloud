-- UTC-day bounded external read counters; no provider data or raw keys.
CREATE TABLE external_read_quota (
 identity TEXT NOT NULL,
 day TEXT NOT NULL,
 n INTEGER NOT NULL CHECK(n BETWEEN 1 AND 500),
 PRIMARY KEY(identity,day)
);
CREATE INDEX external_read_quota_day ON external_read_quota(day);
