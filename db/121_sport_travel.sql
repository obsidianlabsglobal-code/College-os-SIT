-- AD-033: a coach asks the office to approve team travel to a tournament the team is entered in. The travelling squad is
-- the team's selected players when the request is made. The office approves or declines with a reason; the coach may
-- withdraw a request that is still waiting.
CREATE TABLE sport_travel (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  tournament_id uuid NOT NULL,
  destination text NOT NULL CHECK (length(btrim(destination)) BETWEEN 1 AND 200),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 500),
  journey tstzrange NOT NULL CHECK (NOT isempty(journey) AND NOT lower_inf(journey) AND NOT upper_inf(journey)),
  requested_by text NOT NULL REFERENCES "user",
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','declined','withdrawn')),
  decided_by text REFERENCES "user",
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,tournament_id,team_id) REFERENCES tournament_entry (institution_id,tournament_id,team_id),
  CHECK (state IN ('requested','withdrawn') OR (decided_by IS NOT NULL AND reason IS NOT NULL))
);
CREATE TABLE sport_traveller (
  institution_id uuid NOT NULL,
  travel_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,travel_id,student_id),
  FOREIGN KEY (institution_id,travel_id) REFERENCES sport_travel
);
GRANT SELECT, INSERT ON sport_travel, sport_traveller TO nexus_app;
GRANT UPDATE (state,decided_by,reason) ON sport_travel TO nexus_app;
