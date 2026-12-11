-- Phone alert keys without hand-set settings (11 Dec). When NEXUS_PUSH_PUBLIC_KEY and NEXUS_PUSH_PRIVATE_KEY are not set,
-- the web server makes one P-256 key pair itself, once, and keeps it here (lib/push.ts resolvePushKeys). The settings still
-- win when present. One row at most. The private key is read only by the server to sign empty wake-ups: no page, report or
-- export selects this table, and nothing ever updates or deletes the row (a new pair would cut off every subscribed phone).
-- Named 999_zzzzzzzzz_ so it sorts after 999_zzzzzzzz_bus_list.sql.
CREATE TABLE push_key (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  public_key text NOT NULL CHECK (public_key ~ '^[A-Za-z0-9_-]{87}$'),
  private_key text NOT NULL CHECK (private_key ~ '^[A-Za-z0-9_-]{43}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON push_key FROM PUBLIC;
-- The web app reads it and makes it the first time it is needed; the background worker only reads it to sign wake-ups.
GRANT SELECT, INSERT ON push_key TO nexus_app;
GRANT SELECT ON push_key TO nexus_worker;
