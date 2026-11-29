-- CR-022 Startup ideas: an idea is private to its owner and the co-founders who accepted. The owner declares ownership
-- (each founder's contribution, college resources and funding used, a faculty project link) and chooses whom to share with.
CREATE TABLE startup_idea (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 3000),
  resources_used boolean,
  resources_note text CHECK (resources_note IS NULL OR length(btrim(resources_note)) BETWEEN 1 AND 1000),
  funding_used boolean,
  funding_note text CHECK (funding_note IS NULL OR length(btrim(funding_note)) BETWEEN 1 AND 1000),
  project_linked boolean,
  project_id uuid,
  share_mentor boolean NOT NULL DEFAULT false,
  share_incubation boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,project_id) REFERENCES research_project,
  CHECK (project_id IS NULL OR project_linked)
);
CREATE INDEX startup_idea_owner ON startup_idea (institution_id,owner_id);

CREATE TABLE startup_idea_member (
  institution_id uuid NOT NULL,
  idea_id uuid NOT NULL,
  account_id text NOT NULL REFERENCES "user",
  invited_by text NOT NULL REFERENCES "user",
  invited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  accepted_at timestamptz,
  declined_at timestamptz,
  ended_at timestamptz,
  contribution text CHECK (contribution IS NULL OR length(btrim(contribution)) BETWEEN 1 AND 1000),
  PRIMARY KEY (institution_id,idea_id,account_id),
  FOREIGN KEY (institution_id,idea_id) REFERENCES startup_idea,
  CHECK (accepted_at IS NULL OR declined_at IS NULL)
);
CREATE INDEX startup_idea_member_account ON startup_idea_member (institution_id,account_id) WHERE ended_at IS NULL AND declined_at IS NULL;

GRANT SELECT, INSERT ON startup_idea, startup_idea_member TO nexus_app;
GRANT UPDATE (title,summary,resources_used,resources_note,funding_used,funding_note,project_linked,project_id,share_mentor,share_incubation,revision,updated_at)
  ON startup_idea TO nexus_app;
GRANT UPDATE (invited_by,invited_at,accepted_at,declined_at,ended_at,contribution) ON startup_idea_member TO nexus_app;
