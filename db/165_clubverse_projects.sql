CREATE TABLE club_project (
  institution_id uuid NOT NULL, club_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(),
  created_by text NOT NULL REFERENCES "user", kind text NOT NULL CHECK (kind IN ('project','research','temporary')),
  title text NOT NULL, purpose text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), ends_on date,
  archived_at timestamptz, PRIMARY KEY (institution_id,id), FOREIGN KEY (institution_id,club_id) REFERENCES club,
  CHECK (kind<>'temporary' OR ends_on IS NOT NULL)
);
CREATE INDEX club_project_club ON club_project (institution_id,club_id,created_at DESC);

CREATE TABLE club_project_participant (
  institution_id uuid NOT NULL, project_id uuid NOT NULL, account_id text NOT NULL REFERENCES "user",
  home_club_id uuid NOT NULL, added_by text NOT NULL REFERENCES "user", ended_at timestamptz,
  PRIMARY KEY (institution_id,project_id,account_id), FOREIGN KEY (institution_id,project_id) REFERENCES club_project,
  FOREIGN KEY (institution_id,home_club_id,account_id) REFERENCES club_member
);
CREATE TABLE club_project_collaboration (
  institution_id uuid NOT NULL, project_id uuid NOT NULL, partner_club_id uuid NOT NULL,
  responsibility text NOT NULL, offered_by text NOT NULL REFERENCES "user",
  decided_by text REFERENCES "user", decided_at timestamptz, decision text CHECK (decision IN ('accepted','declined')),
  PRIMARY KEY (institution_id,project_id,partner_club_id), FOREIGN KEY (institution_id,project_id) REFERENCES club_project,
  FOREIGN KEY (institution_id,partner_club_id) REFERENCES club,
  CHECK ((decided_by IS NULL AND decided_at IS NULL AND decision IS NULL) OR
     (decided_by IS NOT NULL AND decided_at IS NOT NULL AND decision IS NOT NULL AND decided_by<>offered_by))
);
CREATE TABLE club_project_milestone (
  institution_id uuid NOT NULL, project_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(),
  title text NOT NULL, due_on date NOT NULL, marked_at timestamptz, reviewed_by text REFERENCES "user",
  PRIMARY KEY (institution_id,id), FOREIGN KEY (institution_id,project_id) REFERENCES club_project
);
CREATE TABLE club_research_submission (
  institution_id uuid NOT NULL, project_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(),
  submitted_by text NOT NULL REFERENCES "user", title text NOT NULL, manuscript text NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(), reviewed_by text REFERENCES "user", reviewed_at timestamptz,
  review text, PRIMARY KEY (institution_id,id), FOREIGN KEY (institution_id,project_id) REFERENCES club_project,
  CHECK ((reviewed_by IS NULL AND reviewed_at IS NULL AND review IS NULL) OR
     (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review IS NOT NULL AND reviewed_by<>submitted_by))
);
GRANT SELECT,INSERT ON club_project,club_project_participant,club_project_collaboration,club_project_milestone,club_research_submission TO nexus_app;
GRANT UPDATE (archived_at) ON club_project TO nexus_app;
GRANT UPDATE (ended_at) ON club_project_participant TO nexus_app;
GRANT UPDATE (decided_at,decided_by,decision) ON club_project_collaboration TO nexus_app;
GRANT UPDATE (marked_at,reviewed_by) ON club_project_milestone TO nexus_app;
GRANT UPDATE (reviewed_at,reviewed_by,review) ON club_research_submission TO nexus_app;
