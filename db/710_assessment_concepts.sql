-- FC-008: assessments aligned to approved concepts, finer than course outcomes.
-- A course teacher names a concept under an approved course outcome (SA-019); the head of the course's department now approves or
-- returns it with a reason, and may later retire an approved concept, the same way course outcomes are decided (DH-013).
-- Concepts named before this step start as proposed: practice-quiz tagging (formative only) keeps working with them, but graded
-- question versions and composed drafts use approved concepts only.
ALTER TABLE course_concept
  ADD COLUMN state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','returned','retired')),
  ADD COLUMN decided_by text REFERENCES "user",
  ADD COLUMN decided_at timestamptz,
  ADD COLUMN reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  ADD COLUMN retired_by text REFERENCES "user",
  ADD COLUMN retired_at timestamptz,
  ADD COLUMN retire_reason text CHECK (retire_reason IS NULL OR length(btrim(retire_reason)) BETWEEN 1 AND 500),
  ADD CONSTRAINT course_concept_decided CHECK ((state = 'proposed') = (decided_by IS NULL AND decided_at IS NULL AND reason IS NULL)),
  ADD CONSTRAINT course_concept_retired CHECK ((state = 'retired') = (retired_by IS NOT NULL AND retired_at IS NOT NULL AND retire_reason IS NOT NULL));
-- A returned or retired concept frees its name under the outcome, as a returned course outcome frees its code.
DROP INDEX course_concept_name;
CREATE UNIQUE INDEX course_concept_live_name ON course_concept (institution_id,course_outcome_id,lower(name)) WHERE state IN ('proposed','approved');
CREATE INDEX course_concept_outcome_state ON course_concept (institution_id,course_outcome_id,state);
GRANT UPDATE (state,decided_by,decided_at,reason,retired_by,retired_at,retire_reason) ON course_concept TO nexus_app;

-- Each question version names the approved concepts it assesses. Written with the version and never changed.
CREATE TABLE bank_question_concept (
  institution_id uuid NOT NULL,
  question_id uuid NOT NULL,
  version integer NOT NULL,
  concept_id uuid NOT NULL,
  PRIMARY KEY (institution_id,question_id,version,concept_id),
  FOREIGN KEY (institution_id,question_id,version) REFERENCES bank_question_version ON DELETE CASCADE, -- cleanup only; nexus_app cannot delete
  FOREIGN KEY (institution_id,concept_id) REFERENCES course_concept
);
CREATE INDEX bank_question_concept_concept ON bank_question_concept (institution_id,concept_id);

-- A composed draft records, in the transaction that creates it, the marks it gives each approved concept of its course.
-- Every approved concept of the course is listed; zero marks means the draft does not assess it.
CREATE TABLE assessment_concept (
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  concept_id uuid NOT NULL,
  marks integer NOT NULL CHECK (marks >= 0),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,assignment_id,concept_id),
  FOREIGN KEY (institution_id,assignment_id) REFERENCES assignment ON DELETE CASCADE, -- cleanup only; nexus_app cannot delete
  FOREIGN KEY (institution_id,concept_id) REFERENCES course_concept
);
CREATE INDEX assessment_concept_concept ON assessment_concept (institution_id,concept_id);

GRANT SELECT, INSERT ON bank_question_concept, assessment_concept TO nexus_app;
