-- SP-008, SP-009, SP-012, SP-024: single-elimination brackets and sports grounds.
ALTER TABLE sport_tournament ADD COLUMN format text NOT NULL DEFAULT 'league' CHECK (format IN ('league','knockout'));
CREATE TABLE sport_venue (
  institution_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  venue_type text NOT NULL CHECK (venue_type IN ('field','court','track')),
  PRIMARY KEY (institution_id,resource_id),
  FOREIGN KEY (institution_id,resource_id) REFERENCES campus_resource
);
CREATE TABLE sport_bracket_match (
  institution_id uuid NOT NULL,
  tournament_id uuid NOT NULL,
  round integer NOT NULL CHECK (round BETWEEN 1 AND 5),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 16),
  seed_home_id uuid,
  seed_away_id uuid,
  fixture_id uuid,
  PRIMARY KEY (institution_id,tournament_id,round,position),
  UNIQUE (institution_id,fixture_id),
  FOREIGN KEY (institution_id,tournament_id,seed_home_id) REFERENCES tournament_entry,
  FOREIGN KEY (institution_id,tournament_id,seed_away_id) REFERENCES tournament_entry,
  FOREIGN KEY (institution_id,tournament_id) REFERENCES sport_tournament,
  FOREIGN KEY (institution_id,fixture_id) REFERENCES sport_fixture,
  CHECK ((round=1 AND seed_home_id IS NOT NULL AND seed_away_id IS NOT NULL AND seed_home_id<>seed_away_id)
    OR (round>1 AND seed_home_id IS NULL AND seed_away_id IS NULL))
);
GRANT SELECT,INSERT ON sport_venue,sport_bracket_match TO nexus_app;
GRANT UPDATE (fixture_id) ON sport_bracket_match TO nexus_app;
