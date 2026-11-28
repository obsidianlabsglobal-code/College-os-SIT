ALTER TABLE learning_goal ADD UNIQUE (institution_id,id,student_id);
CREATE TABLE learning_plan (
  institution_id uuid NOT NULL REFERENCES institution, id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user", goal_id uuid, title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  kind text NOT NULL CHECK (kind IN ('study','revision')), scheduled_on date NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 5 AND 240), complete boolean NOT NULL DEFAULT false,
  PRIMARY KEY (institution_id,id), FOREIGN KEY (institution_id,goal_id,student_id) REFERENCES learning_goal(institution_id,id,student_id),
  CHECK (kind <> 'revision' OR goal_id IS NOT NULL)
);
CREATE INDEX learning_plan_owner ON learning_plan(institution_id,student_id,scheduled_on,id);
CREATE TABLE practice_question (
  institution_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), offering_id uuid NOT NULL,
  question_id uuid NOT NULL, question_version integer NOT NULL, explanation text NOT NULL CHECK (length(btrim(explanation)) BETWEEN 1 AND 2000),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(), withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id), UNIQUE (institution_id,offering_id,question_id,question_version),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  FOREIGN KEY (institution_id,question_id,question_version) REFERENCES bank_question_version(institution_id,question_id,version)
);
CREATE TABLE practice_answer (
  institution_id uuid NOT NULL, question_id uuid NOT NULL, student_id text NOT NULL REFERENCES "user",
  answer text NOT NULL CHECK (length(btrim(answer)) BETWEEN 1 AND 2000),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,question_id,student_id),
  FOREIGN KEY (institution_id,question_id) REFERENCES practice_question(institution_id,id)
);
GRANT SELECT,INSERT ON learning_plan,practice_question,practice_answer TO nexus_app;
GRANT UPDATE (complete) ON learning_plan TO nexus_app;
GRANT UPDATE (withdrawn_at) ON practice_question TO nexus_app;
