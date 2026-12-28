-- When one part of a page cannot be read, the page says so and the rest works (lib/part-failure.ts). How often that happens is counted here, so
-- /api/health can say "degraded" whichever small server is asked. One line for each release, part, short code and hour: no person, no
-- college, no message.
CREATE TABLE part_failure (
  version text NOT NULL CHECK (char_length(version)<=80),
  part text NOT NULL CHECK (part ~ '^[a-z0-9./_-]{1,80}$'),
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{1,40}$'),
  hour timestamptz NOT NULL,
  failures integer NOT NULL DEFAULT 1 CHECK (failures>0),
  last_at timestamptz NOT NULL,
  PRIMARY KEY (version,part,code,hour)
);
CREATE INDEX part_failure_recent ON part_failure (last_at);
GRANT SELECT, INSERT, DELETE ON part_failure TO nexus_app;
GRANT UPDATE (failures,last_at) ON part_failure TO nexus_app;
