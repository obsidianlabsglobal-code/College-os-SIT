-- PL-003: guided (Socratic) questions. A teacher on a course writes a sequence of guiding questions for a topic; each
-- step lists the key points a good answer covers, with the phrases that count as covering it, and a hint. A student on
-- the course answers one step at a time; each answer is checked against the key points by phrase matching and the
-- missed points are shown as reasoning gaps. Answers are private to the student; teachers see counts only.
CREATE TABLE guided_set (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  topic text NOT NULL CHECK (length(btrim(topic)) BETWEEN 1 AND 160),
  intro text CHECK (intro IS NULL OR length(btrim(intro)) BETWEEN 1 AND 1000),
  steps integer NOT NULL CHECK (steps BETWEEN 1 AND 12),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK (withdrawn_at IS NULL OR published_at IS NOT NULL)
);
CREATE INDEX guided_set_offering ON guided_set (institution_id,offering_id,created_at DESC);

CREATE TABLE guided_step (
  institution_id uuid NOT NULL,
  set_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 12),
  prompt text NOT NULL CHECK (length(btrim(prompt)) BETWEEN 1 AND 1000),
  hint text NOT NULL CHECK (length(btrim(hint)) BETWEEN 1 AND 1000),
  PRIMARY KEY (institution_id,set_id,position),
  FOREIGN KEY (institution_id,set_id) REFERENCES guided_set
);

CREATE TABLE guided_key_point (
  institution_id uuid NOT NULL,
  set_id uuid NOT NULL,
  position integer NOT NULL,
  point integer NOT NULL CHECK (point BETWEEN 1 AND 6),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 200),
  phrases text[] NOT NULL CHECK (cardinality(phrases) BETWEEN 1 AND 8),
  PRIMARY KEY (institution_id,set_id,position,point),
  FOREIGN KEY (institution_id,set_id,position) REFERENCES guided_step
);

CREATE TABLE guided_attempt (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  set_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  answered integer NOT NULL DEFAULT 0 CHECK (answered BETWEEN 0 AND 12),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,set_id) REFERENCES guided_set
);
CREATE UNIQUE INDEX guided_attempt_open ON guided_attempt (institution_id,set_id,student_id) WHERE finished_at IS NULL;
CREATE INDEX guided_attempt_student ON guided_attempt (institution_id,student_id,set_id,started_at DESC);

CREATE TABLE guided_response (
  institution_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 12),
  answer text NOT NULL CHECK (length(btrim(answer)) BETWEEN 1 AND 2000),
  covered integer[] NOT NULL,
  missed integer[] NOT NULL,
  answered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,attempt_id,position),
  FOREIGN KEY (institution_id,attempt_id) REFERENCES guided_attempt
);

GRANT SELECT, INSERT ON guided_set, guided_step, guided_key_point, guided_attempt, guided_response TO nexus_app;
GRANT UPDATE (published_at, withdrawn_at) ON guided_set TO nexus_app;
GRANT UPDATE (answered, finished_at) ON guided_attempt TO nexus_app;
