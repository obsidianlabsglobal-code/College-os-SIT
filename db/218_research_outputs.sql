-- CR-024: research milestone outputs. Current members of a project's opt-in research team submit an output (text and an
-- optional private PDF or text file) against a dated milestone; the supervising teacher accepts it or asks for changes with
-- a note. Only team members, the supervisor and the department head read them.
CREATE TABLE research_output (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  milestone_id uuid NOT NULL,
  submitted_by text NOT NULL REFERENCES "user",
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 2000),
  file_name text CHECK (file_name IS NULL OR length(file_name) BETWEEN 1 AND 150),
  file_mime text CHECK (file_mime IS NULL OR file_mime IN ('text/plain','application/pdf')),
  file_bytes bytea CHECK (file_bytes IS NULL OR octet_length(file_bytes) BETWEEN 1 AND 5242880),
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','accepted','changes')),
  reviewed_by text REFERENCES "user",
  reviewed_at timestamptz,
  review_note text CHECK (review_note IS NULL OR length(btrim(review_note)) BETWEEN 1 AND 1000),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,milestone_id) REFERENCES research_milestone,
  CHECK (num_nonnulls(file_name,file_mime,file_bytes) IN (0,3)),
  CHECK ((state='submitted') = (reviewed_by IS NULL AND reviewed_at IS NULL)),
  CHECK (state<>'changes' OR review_note IS NOT NULL)
);
-- One output awaiting review and at most one accepted output per milestone.
CREATE UNIQUE INDEX research_output_pending ON research_output (institution_id,milestone_id) WHERE state='submitted';
CREATE UNIQUE INDEX research_output_accepted ON research_output (institution_id,milestone_id) WHERE state='accepted';
GRANT SELECT, INSERT ON research_output TO nexus_app;
GRANT UPDATE (state,reviewed_by,reviewed_at,review_note) ON research_output TO nexus_app;
