-- CR-030: only current students who opt in may receive research team invitations.
CREATE TABLE research_team_opt_in (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,student_id)
);
CREATE TABLE research_team_invitation (
  institution_id uuid NOT NULL,
  project_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  invited_by text NOT NULL REFERENCES "user",
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','accepted','declined')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,project_id,student_id),
  FOREIGN KEY (institution_id,project_id) REFERENCES research_team
);
CREATE INDEX research_team_invitation_inbox ON research_team_invitation (institution_id,student_id,created_at DESC,project_id)
  WHERE state='pending';
GRANT SELECT, INSERT, DELETE ON research_team_opt_in TO nexus_app;
GRANT SELECT, INSERT ON research_team_invitation TO nexus_app;
GRANT UPDATE (state) ON research_team_invitation TO nexus_app;
