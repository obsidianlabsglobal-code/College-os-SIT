-- A private calendar address a student or a teacher adds to their phone's calendar (lib/calendar-feed.ts). Only the SHA-256 fingerprint of the
-- 32-byte token is kept, so the address is shown once and cannot be read back. One live address for each person and role in a college.
-- hour_start and hour_reads: how often it was read in the running hour, for the limit. last_read_at: "last used" on Settings.
CREATE TABLE calendar_feed (
  institution_id uuid NOT NULL REFERENCES institution(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user"(id),
  role text NOT NULL CHECK (role IN ('student','faculty')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  last_read_at timestamptz,
  hour_start timestamptz,
  hour_reads integer NOT NULL DEFAULT 0 CHECK (hour_reads >= 0),
  PRIMARY KEY (institution_id,id)
);
CREATE UNIQUE INDEX calendar_feed_live ON calendar_feed (institution_id,account_id,role) WHERE cancelled_at IS NULL;
GRANT SELECT, INSERT ON calendar_feed TO nexus_app;
GRANT UPDATE (cancelled_at,last_read_at,hour_start,hour_reads) ON calendar_feed TO nexus_app;
