-- ID-017: the first sign-in tour inside the NEXUS Driver bus-phone app, saved per driver and institution. It is a
-- different tour from the driver's NEXUS web page tour, so it has its own row: finished, skipped or turned_off
-- ("Don't show again") hides the bus-phone tour. A web "Don't show again" (guide_walkthrough turned_off) hides it too.
CREATE TABLE guide_phone_walkthrough (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  outcome text NOT NULL CHECK (outcome IN ('finished','skipped','turned_off')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id)
);
GRANT SELECT, INSERT ON guide_phone_walkthrough TO nexus_app;
GRANT UPDATE (outcome,updated_at) ON guide_phone_walkthrough TO nexus_app;
