-- SP-002, SP-015, SP-018: player-controlled sporting details, explicit eligibility rules and approved season dates.
CREATE TABLE sport_player_profile (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  sport text NOT NULL CHECK (length(btrim(sport)) BETWEEN 1 AND 60),
  position text NOT NULL CHECK (length(btrim(position)) BETWEEN 1 AND 100),
  visible boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id, student_id)
);
ALTER TABLE sport_team ADD COLUMN needs_enrolment boolean NOT NULL DEFAULT false;
CREATE TABLE sport_calendar_date (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  day date NOT NULL,
  published_by text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,tournament_id) REFERENCES sport_tournament,
  UNIQUE(institution_id,tournament_id,day,title)
);
GRANT SELECT, INSERT ON sport_player_profile, sport_calendar_date TO nexus_app;
GRANT UPDATE (sport,position,visible,updated_at) ON sport_player_profile TO nexus_app;
GRANT UPDATE (needs_enrolment) ON sport_team TO nexus_app;
GRANT DELETE ON sport_calendar_date TO nexus_app;
