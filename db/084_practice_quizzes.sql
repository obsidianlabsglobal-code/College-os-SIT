-- PL-008: practice quizzes. A teacher writes multiple-choice practice for a course they teach and publishes it;
-- students on that course attempt it and see the explanations. Attempts are private practice, never marks.
CREATE TABLE practice_quiz (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
CREATE INDEX practice_quiz_offering ON practice_quiz (institution_id,offering_id,created_at DESC);

CREATE TABLE practice_question (
  institution_id uuid NOT NULL,
  quiz_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 30),
  prompt text NOT NULL CHECK (length(btrim(prompt)) BETWEEN 1 AND 1000),
  options text[] NOT NULL CHECK (cardinality(options) BETWEEN 2 AND 5),
  answer integer NOT NULL CHECK (answer >= 0 AND answer < cardinality(options)),
  explanation text NOT NULL CHECK (length(btrim(explanation)) BETWEEN 1 AND 2000),
  PRIMARY KEY (institution_id,quiz_id,position),
  FOREIGN KEY (institution_id,quiz_id) REFERENCES practice_quiz
);

CREATE TABLE quiz_attempt (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  quiz_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  answers integer[] NOT NULL,
  score integer NOT NULL CHECK (score >= 0),
  total integer NOT NULL CHECK (total > 0 AND score <= total),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,quiz_id) REFERENCES practice_quiz
);
CREATE INDEX quiz_attempt_student ON quiz_attempt (institution_id,student_id,quiz_id,created_at DESC);

GRANT SELECT, INSERT ON practice_quiz, practice_question, quiz_attempt TO nexus_app;
GRANT UPDATE (published_at, withdrawn_at) ON practice_quiz TO nexus_app;
