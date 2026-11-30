-- SP-021: before an external opponent (a college that is not on NEXUS) can be scheduled, the sports office records
-- who that opponent is and how it confirmed them. Only an official role is kept, never a personal contact.
-- Results against external opponents stay inside this college unless the office shares one by invitation (db/173).
CREATE TABLE sport_external_opponent (
  institution_id uuid NOT NULL,
  team_id uuid NOT NULL,
  institution_name text NOT NULL CHECK (length(btrim(institution_name)) BETWEEN 1 AND 200),
  contact_role text NOT NULL CHECK (length(btrim(contact_role)) BETWEEN 1 AND 120),
  method text NOT NULL CHECK (method IN ('official_letter','official_email','federation_listing','office_call')),
  verified_by text NOT NULL REFERENCES "user",
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,team_id),
  FOREIGN KEY (institution_id,team_id) REFERENCES sport_team ON DELETE CASCADE
);
GRANT SELECT, INSERT ON sport_external_opponent TO nexus_app;
