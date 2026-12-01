CREATE TABLE research_opening (
  institution_id uuid NOT NULL,
  project_id uuid NOT NULL,
  public_title text NOT NULL CHECK (length(btrim(public_title)) BETWEEN 1 AND 160),
  public_summary text NOT NULL CHECK (length(btrim(public_summary)) BETWEEN 1 AND 1200),
  deadline date NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  published_by text NOT NULL REFERENCES "user",
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,project_id),
  FOREIGN KEY (institution_id,project_id) REFERENCES research_project
);
CREATE INDEX research_opening_current ON research_opening (institution_id,deadline,project_id) WHERE withdrawn_at IS NULL;
GRANT SELECT, INSERT ON research_opening TO nexus_app;
GRANT UPDATE (public_title,public_summary,deadline,revision,published_by,published_at,withdrawn_at) ON research_opening TO nexus_app;
