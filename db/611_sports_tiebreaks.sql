-- SP-024: each knockout tournament declares how a level score is settled. The assigned official records the
-- decisive tie-break score with the result; only that verified tie-break winner advances.
ALTER TABLE sport_tournament ADD COLUMN tiebreak text CHECK (tiebreak IN ('penalties','extra_time','super_over','sudden_death'));
ALTER TABLE sport_tournament ADD CONSTRAINT sport_tournament_tiebreak_knockout CHECK (tiebreak IS NULL OR format='knockout');
GRANT UPDATE (tiebreak) ON sport_tournament TO nexus_app;

ALTER TABLE sport_fixture ADD COLUMN tiebreak_home integer CHECK (tiebreak_home >= 0);
ALTER TABLE sport_fixture ADD COLUMN tiebreak_away integer CHECK (tiebreak_away >= 0);
ALTER TABLE sport_fixture ADD CONSTRAINT sport_fixture_tiebreak_decisive CHECK (
  (tiebreak_home IS NULL AND tiebreak_away IS NULL)
  OR (state='completed' AND home_score=away_score AND tiebreak_home IS NOT NULL AND tiebreak_away IS NOT NULL AND tiebreak_home<>tiebreak_away));
GRANT UPDATE (tiebreak_home,tiebreak_away) ON sport_fixture TO nexus_app;
