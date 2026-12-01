-- ID-010: per-college retention periods. The office of an institution may set its own keep period for the record
-- classes the clean-up already handles that belong to one institution (phone alert messages, recent searches), within
-- a floor and a ceiling (lib/retention.ts, docs/PRIVACY_RETENTION.md). The bounds are also enforced here. Setting a
-- period is audited as the admin; the worker only reads these rows.
CREATE TABLE IF NOT EXISTS retention_setting (
  institution_id uuid NOT NULL REFERENCES institution,
  record_class text NOT NULL CHECK (record_class IN ('push_message','search_recent')),
  keep_days integer NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  set_by text NOT NULL REFERENCES "user",
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,record_class),
  CHECK ((record_class = 'push_message' AND keep_days BETWEEN 1 AND 30) OR (record_class = 'search_recent' AND keep_days BETWEEN 7 AND 180))
);
GRANT SELECT, INSERT ON retention_setting TO nexus_app;
GRANT UPDATE (keep_days,reason,set_by,set_at) ON retention_setting TO nexus_app;
GRANT SELECT ON retention_setting TO nexus_worker;
