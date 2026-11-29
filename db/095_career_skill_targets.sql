-- CR-011: private skill goals and links to the student's own curated evidence.
CREATE TABLE career_skill_target (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  skill text NOT NULL CHECK (length(btrim(skill)) BETWEEN 1 AND 100),
  PRIMARY KEY (institution_id, student_id, id)
);
CREATE UNIQUE INDEX career_skill_target_name ON career_skill_target (institution_id, student_id, lower(skill));
CREATE TABLE career_skill_evidence (
  institution_id uuid NOT NULL,
  student_id text NOT NULL,
  target_id uuid NOT NULL,
  source text NOT NULL,
  source_id uuid NOT NULL,
  PRIMARY KEY (institution_id, student_id, target_id),
  FOREIGN KEY (institution_id, student_id, target_id) REFERENCES career_skill_target ON DELETE CASCADE,
  FOREIGN KEY (institution_id, student_id, source, source_id) REFERENCES portfolio_item ON DELETE CASCADE
);
GRANT SELECT, INSERT, DELETE ON career_skill_target, career_skill_evidence TO nexus_app;
GRANT UPDATE (source, source_id) ON career_skill_evidence TO nexus_app;
