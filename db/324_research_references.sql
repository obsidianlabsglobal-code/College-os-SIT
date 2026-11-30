-- AGFT-010: the lead of a research project keeps its reference list (citation and optional web address). Readers of the
-- project read the list. References are removed, not edited.
CREATE TABLE research_reference (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  citation text NOT NULL CHECK (length(btrim(citation)) BETWEEN 1 AND 500),
  link text CHECK (link IS NULL OR (link ~ '^https://' AND length(link) <= 500)),
  added_by text NOT NULL REFERENCES "user",
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,project_id) REFERENCES research_project
);
CREATE INDEX research_reference_project ON research_reference (institution_id,project_id,added_at);
GRANT SELECT, INSERT, DELETE ON research_reference TO nexus_app;
