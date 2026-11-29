-- CR-037: verified individual project contributions. A team member submits an artifact with consent to share it; the named
-- reviewer (the project's supervising teacher at submission) verifies or declines it. Verified contributions with consent
-- appear in the student's portfolio under the profile's visibility; withdrawing consent removes it at once.
CREATE TABLE research_contribution (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  reviewer_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 2000),
  file_name text CHECK (file_name IS NULL OR length(file_name) BETWEEN 1 AND 150),
  file_mime text CHECK (file_mime IS NULL OR file_mime IN ('text/plain','application/pdf')),
  file_bytes bytea CHECK (file_bytes IS NULL OR octet_length(file_bytes) BETWEEN 1 AND 5242880),
  consent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','verified','declined')),
  reviewed_at timestamptz,
  review_note text CHECK (review_note IS NULL OR length(btrim(review_note)) BETWEEN 1 AND 1000),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,project_id) REFERENCES research_project,
  CHECK (num_nonnulls(file_name,file_mime,file_bytes) IN (0,3)),
  CHECK ((state='submitted') = (reviewed_at IS NULL)),
  CHECK (state<>'declined' OR review_note IS NOT NULL),
  CHECK (student_id<>reviewer_id)
);
CREATE INDEX research_contribution_student ON research_contribution (institution_id,student_id) WHERE withdrawn_at IS NULL AND state='verified';
CREATE INDEX research_contribution_reviewer ON research_contribution (institution_id,reviewer_id,state);
GRANT SELECT, INSERT ON research_contribution TO nexus_app;
GRANT UPDATE (withdrawn_at,state,reviewed_at,review_note) ON research_contribution TO nexus_app;
