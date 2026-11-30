-- SP-002: the player chooses who reads their sporting profile (team-mates and coach, or their whole college) and which
-- verified items appear: their position and individual verified results. Nothing the player did not choose is shown.
ALTER TABLE sport_player_profile
  ADD COLUMN audience text NOT NULL DEFAULT 'college' CHECK (audience IN ('team','college')),
  ADD COLUMN show_position boolean NOT NULL DEFAULT true;
CREATE TABLE sport_profile_result (
  institution_id uuid NOT NULL,
  student_id text NOT NULL,
  fixture_id uuid NOT NULL,
  PRIMARY KEY (institution_id,student_id,fixture_id),
  FOREIGN KEY (institution_id,student_id) REFERENCES sport_player_profile ON DELETE CASCADE,
  FOREIGN KEY (institution_id,fixture_id,student_id) REFERENCES fixture_participant ON DELETE CASCADE
);
GRANT SELECT, INSERT, DELETE ON sport_profile_result TO nexus_app;
GRANT UPDATE (audience,show_position) ON sport_player_profile TO nexus_app;
