-- SP-008 / SP-022: knockout entrants carry an optional seed (1 is strongest); any field of 2 to 32 entrants is drawn
-- into the next power-of-two bracket, and the top seeds receive byes. A bye is a first-round match with no away team
-- and never a fixture; its team advances without playing.
ALTER TABLE tournament_entry ADD COLUMN seed integer CHECK (seed BETWEEN 1 AND 32);
ALTER TABLE tournament_entry ADD CONSTRAINT tournament_entry_seed_unique UNIQUE (institution_id,tournament_id,seed);
GRANT UPDATE (seed) ON tournament_entry TO nexus_app;

ALTER TABLE sport_bracket_match DROP CONSTRAINT sport_bracket_match_check;
ALTER TABLE sport_bracket_match ADD CONSTRAINT sport_bracket_match_check CHECK (
  (round=1 AND seed_home_id IS NOT NULL AND (seed_away_id IS NULL OR seed_home_id<>seed_away_id))
  OR (round>1 AND seed_home_id IS NULL AND seed_away_id IS NULL));
ALTER TABLE sport_bracket_match ADD CONSTRAINT sport_bracket_bye_unplayed CHECK (seed_away_id IS NOT NULL OR round>1 OR fixture_id IS NULL);
