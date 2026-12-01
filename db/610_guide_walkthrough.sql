-- ID-017: the first sign-in walkthrough, per member, institution and role. A row means it is no longer shown:
-- finished or skipped hides it for that role; turned_off ("Don't show again") hides it for every role in the institution.
CREATE TABLE guide_walkthrough (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  role text NOT NULL CHECK (role IN ('student','faculty','hod','admin','principal','transport','driver')),
  outcome text NOT NULL CHECK (outcome IN ('finished','skipped','turned_off')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id,role)
);
GRANT SELECT, INSERT ON guide_walkthrough TO nexus_app;
GRANT UPDATE (outcome,updated_at) ON guide_walkthrough TO nexus_app;
