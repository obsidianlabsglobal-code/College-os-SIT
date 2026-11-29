-- PL-009: a student's private concept map. Concepts belong to one student; links join two of that student's concepts;
-- a concept can cite course materials the student can read (re-checked on every read) and the student's own learning goals.
CREATE TABLE concept (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,student_id,id)
);
CREATE UNIQUE INDEX concept_live_title ON concept (institution_id,student_id,lower(btrim(title))) WHERE removed_at IS NULL;

CREATE TABLE concept_link (
  institution_id uuid NOT NULL,
  student_id text NOT NULL,
  from_id uuid NOT NULL,
  to_id uuid NOT NULL,
  label text CHECK (label IS NULL OR length(btrim(label)) BETWEEN 1 AND 60),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,from_id,to_id),
  FOREIGN KEY (institution_id,student_id,from_id) REFERENCES concept (institution_id,student_id,id),
  FOREIGN KEY (institution_id,student_id,to_id) REFERENCES concept (institution_id,student_id,id),
  CHECK (from_id <> to_id)
);

CREATE TABLE concept_source (
  institution_id uuid NOT NULL,
  student_id text NOT NULL,
  concept_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,concept_id,resource_id),
  FOREIGN KEY (institution_id,student_id,concept_id) REFERENCES concept (institution_id,student_id,id),
  FOREIGN KEY (institution_id,resource_id) REFERENCES course_resource
);

CREATE TABLE concept_goal (
  institution_id uuid NOT NULL,
  student_id text NOT NULL,
  concept_id uuid NOT NULL,
  goal_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,concept_id,goal_id),
  FOREIGN KEY (institution_id,student_id,concept_id) REFERENCES concept (institution_id,student_id,id),
  FOREIGN KEY (institution_id,goal_id) REFERENCES learning_goal
);

GRANT SELECT, INSERT ON concept, concept_link, concept_source, concept_goal TO nexus_app;
GRANT UPDATE (title, note, removed_at) ON concept TO nexus_app;
GRANT DELETE ON concept_link, concept_source, concept_goal TO nexus_app;
