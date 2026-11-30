-- AGHD-002: the office records an approved weekly teaching-hour limit per teacher; workload planning compares
-- each teacher's published class hours for the next 7 days with it. One current value per teacher; history is in audit.
CREATE TABLE teaching_hour_limit (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  weekly_hours numeric(4,1) NOT NULL CHECK (weekly_hours BETWEEN 1 AND 40),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  set_by text NOT NULL REFERENCES "user",
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id)
);
GRANT SELECT, INSERT ON teaching_hour_limit TO nexus_app;
GRANT UPDATE (weekly_hours,revision,set_by,set_at) ON teaching_hour_limit TO nexus_app;
