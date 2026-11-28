CREATE TABLE research_team (
  institution_id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  capacity integer NOT NULL CHECK (capacity BETWEEN 2 AND 20),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  PRIMARY KEY (institution_id,project_id),
  FOREIGN KEY (institution_id,project_id) REFERENCES research_project
);

CREATE TABLE research_team_member (
  institution_id uuid NOT NULL,
  project_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  PRIMARY KEY (institution_id,project_id,student_id),
  FOREIGN KEY (institution_id,project_id) REFERENCES research_team
);
CREATE INDEX research_team_member_active ON research_team_member(institution_id,student_id,project_id) WHERE ended_at IS NULL;
GRANT SELECT, INSERT ON research_team,research_team_member TO nexus_app;
GRANT UPDATE (closed_at) ON research_team TO nexus_app;
GRANT UPDATE (joined_at,ended_at) ON research_team_member TO nexus_app;
