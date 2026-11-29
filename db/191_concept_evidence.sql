-- SA-019: concept-level learning evidence. A current teacher of a course names concepts under one of its approved course outcomes
-- and tags practice-quiz questions with them. A student sees, from their own attempts only, how they answered the tagged questions
-- of each concept. Graded work has no per-question marks, so this evidence is practice (formative) only and is labelled so.
CREATE TABLE course_concept (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  course_outcome_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text CHECK (description IS NULL OR length(btrim(description)) BETWEEN 1 AND 300),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,course_outcome_id) REFERENCES course_outcome
);
CREATE UNIQUE INDEX course_concept_name ON course_concept (institution_id,course_outcome_id,lower(name));

CREATE TABLE practice_question_concept (
  institution_id uuid NOT NULL,
  quiz_id uuid NOT NULL,
  position integer NOT NULL,
  concept_id uuid NOT NULL,
  tagged_by text NOT NULL REFERENCES "user",
  tagged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,quiz_id,position,concept_id),
  FOREIGN KEY (institution_id,quiz_id,position) REFERENCES practice_question,
  FOREIGN KEY (institution_id,concept_id) REFERENCES course_concept
);
CREATE INDEX practice_question_concept_concept ON practice_question_concept (institution_id,concept_id);

GRANT SELECT, INSERT ON course_concept, practice_question_concept TO nexus_app;
GRANT DELETE ON practice_question_concept TO nexus_app;
