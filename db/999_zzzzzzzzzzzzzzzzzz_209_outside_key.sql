-- A key for other software of the college (lib/outside-key.ts, /help/software): a website or a notice board that shows the timetable, the notices
-- for everyone and counts per class, and may leave a notice as a draft. Only the SHA-256 fingerprint of the 32-byte key is kept, so it is shown
-- once. There is no key until the office makes one, and a taken-back key stays here as a line without use. hour_start and hour_calls: how often it
-- was used in the running hour, for the limit. Additive: the previous build does not know the table.
CREATE TABLE outside_key (
  institution_id uuid NOT NULL REFERENCES institution(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  key_hash text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  may_draft boolean NOT NULL DEFAULT false,
  created_by text NOT NULL REFERENCES "user"(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_by text REFERENCES "user"(id),
  ended_at timestamptz,
  last_used_at timestamptz,
  hour_start timestamptz,
  hour_calls integer NOT NULL DEFAULT 0 CHECK (hour_calls >= 0),
  PRIMARY KEY (institution_id,id),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
GRANT SELECT, INSERT ON outside_key TO nexus_app;
GRANT UPDATE (ended_by,ended_at,last_used_at,hour_start,hour_calls) ON outside_key TO nexus_app;
INSERT INTO erasure_rule (table_name,key,how) VALUES ('outside_key','created_by','staff'),('outside_key','ended_by','staff');
