-- PL-013 (see INV-003): learning recovery. A teacher of the course tags a practice quiz with the approved course outcomes
-- it practises. A student whose evidence on an outcome is low picks it as a gap, practises teacher-written questions on it,
-- then reassesses on different questions. The before and after evidence is the student's private record; marks never change.
CREATE TABLE practice_quiz_outcome (
  institution_id uuid NOT NULL,
  quiz_id uuid NOT NULL,
  course_outcome_id uuid NOT NULL,
  tagged_by text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,quiz_id,course_outcome_id),
  FOREIGN KEY (institution_id,quiz_id) REFERENCES practice_quiz,
  FOREIGN KEY (institution_id,course_outcome_id) REFERENCES course_outcome
);

CREATE TABLE learning_recovery (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  offering_id uuid NOT NULL,
  course_outcome_id uuid NOT NULL,
  gap_source text NOT NULL CHECK (gap_source IN ('assessment','quiz')),
  before_percent integer NOT NULL CHECK (before_percent BETWEEN 0 AND 100),
  state text NOT NULL DEFAULT 'practising' CHECK (state IN ('practising','reassessing','completed','stopped')),
  practice_score integer,
  practice_total integer CHECK (practice_total BETWEEN 1 AND 10),
  after_score integer,
  after_total integer CHECK (after_total BETWEEN 1 AND 10),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  practised_at timestamptz,
  completed_at timestamptz,
  stopped_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  FOREIGN KEY (institution_id,course_outcome_id) REFERENCES course_outcome,
  CHECK (practice_score IS NULL OR practice_score BETWEEN 0 AND practice_total),
  CHECK (after_score IS NULL OR after_score BETWEEN 0 AND after_total),
  CHECK ((practised_at IS NULL) = (practice_score IS NULL) AND (practice_score IS NULL) = (practice_total IS NULL)),
  CHECK ((completed_at IS NULL) = (after_score IS NULL) AND (after_score IS NULL) = (after_total IS NULL)),
  CHECK ((state = 'completed') = (completed_at IS NOT NULL)),
  CHECK ((state = 'stopped') = (stopped_at IS NOT NULL)),
  CHECK (state NOT IN ('reassessing','completed') OR practised_at IS NOT NULL)
);
CREATE UNIQUE INDEX learning_recovery_open ON learning_recovery (institution_id,student_id,offering_id,course_outcome_id)
  WHERE state IN ('practising','reassessing');
CREATE INDEX learning_recovery_student ON learning_recovery (institution_id,student_id,started_at DESC);

-- Each question appears at most once in a recovery, so the reassessment never repeats a practice question.
CREATE TABLE learning_recovery_item (
  institution_id uuid NOT NULL,
  recovery_id uuid NOT NULL,
  stage text NOT NULL CHECK (stage IN ('practice','reassess')),
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 10),
  quiz_id uuid NOT NULL,
  position integer NOT NULL,
  chosen integer CHECK (chosen IS NULL OR chosen BETWEEN 0 AND 4),
  PRIMARY KEY (institution_id,recovery_id,stage,ordinal),
  UNIQUE (institution_id,recovery_id,quiz_id,position),
  FOREIGN KEY (institution_id,recovery_id) REFERENCES learning_recovery,
  FOREIGN KEY (institution_id,quiz_id,position) REFERENCES practice_question
);

GRANT SELECT, INSERT ON practice_quiz_outcome, learning_recovery, learning_recovery_item TO nexus_app;
GRANT DELETE ON practice_quiz_outcome TO nexus_app;
GRANT UPDATE (state, practice_score, practice_total, after_score, after_total, practised_at, completed_at, stopped_at) ON learning_recovery TO nexus_app;
GRANT UPDATE (chosen) ON learning_recovery_item TO nexus_app;
