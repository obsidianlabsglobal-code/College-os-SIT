-- PL-005 / PL-007 / PL-011 / PL-014 / PL-015: a student's private learning space. Rows belong to one student;
-- only a reflection the student explicitly shares is readable by their current mentor.
CREATE TABLE learning_goal (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  target_on date,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX learning_goal_student ON learning_goal (institution_id,student_id,created_at DESC);

CREATE TABLE learning_bookmark (
  institution_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  resource_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,student_id,resource_id),
  FOREIGN KEY (institution_id,resource_id) REFERENCES course_resource
);

CREATE TABLE learning_reflection (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  shared boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX learning_reflection_student ON learning_reflection (institution_id,student_id,created_at DESC);

-- Leitner boxes 1-5; a card is due on due_on (Asia/Kolkata date chosen by the service).
CREATE TABLE flashcard (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  deck text NOT NULL CHECK (length(btrim(deck)) BETWEEN 1 AND 60),
  front text NOT NULL CHECK (length(btrim(front)) BETWEEN 1 AND 300),
  back text NOT NULL CHECK (length(btrim(back)) BETWEEN 1 AND 600),
  box integer NOT NULL DEFAULT 1 CHECK (box BETWEEN 1 AND 5),
  due_on date NOT NULL,
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX flashcard_due ON flashcard (institution_id,student_id,due_on);

CREATE TABLE focus_session (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  topic text CHECK (topic IS NULL OR length(topic) <= 120),
  minutes integer NOT NULL CHECK (minutes BETWEEN 1 AND 180),
  ended_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX focus_session_student ON focus_session (institution_id,student_id,ended_at DESC);

GRANT SELECT, INSERT ON learning_goal, learning_bookmark, learning_reflection, flashcard, focus_session TO nexus_app;
GRANT UPDATE (done_at) ON learning_goal TO nexus_app;
GRANT UPDATE (shared) ON learning_reflection TO nexus_app;
GRANT UPDATE (box,due_on) ON flashcard TO nexus_app;
GRANT DELETE ON learning_bookmark TO nexus_app;
