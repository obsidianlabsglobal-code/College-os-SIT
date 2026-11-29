-- CR-015: a private applicant checklist. This deliberately grants no access to reviewers.
CREATE TABLE application_material (
  institution_id uuid NOT NULL,
  listing_id uuid NOT NULL,
  student_id text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 160),
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,listing_id,student_id,id),
  FOREIGN KEY (institution_id,listing_id,student_id) REFERENCES opportunity_application ON DELETE CASCADE
);
GRANT SELECT, INSERT, DELETE ON application_material TO nexus_app;
GRANT UPDATE (done_at) ON application_material TO nexus_app;
