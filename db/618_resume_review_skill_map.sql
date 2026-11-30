-- CR-013: a student shares one saved résumé revision with a current mentor, who leaves one review comment.
-- The shared text is a copy of that revision; withdrawing it or the mentoring link ending hides it from the reviewer.
CREATE TABLE resume_review (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  reviewer_id text NOT NULL REFERENCES "user",
  revision integer NOT NULL CHECK (revision > 0),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 12000),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  comment text CHECK (comment IS NULL OR length(btrim(comment)) BETWEEN 1 AND 3000),
  reviewed_at timestamptz,
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK (student_id <> reviewer_id),
  CHECK ((comment IS NULL) = (reviewed_at IS NULL)),
  CHECK (reviewed_at IS NULL OR withdrawn_at IS NULL)
);
CREATE UNIQUE INDEX resume_review_open ON resume_review (institution_id,student_id) WHERE reviewed_at IS NULL AND withdrawn_at IS NULL;
GRANT SELECT, INSERT ON resume_review TO nexus_app;
GRANT UPDATE (comment,reviewed_at,withdrawn_at) ON resume_review TO nexus_app;

-- CR-012: the office maps a skill to a course, a published research opening or a verified listing.
-- Records are checked when mapped and again when a student reads a pathway.
CREATE TABLE career_skill_map (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  skill text NOT NULL CHECK (length(btrim(skill)) BETWEEN 1 AND 100),
  skill_key text GENERATED ALWAYS AS (lower(btrim(skill))) STORED,
  record_kind text NOT NULL CHECK (record_kind IN ('course','research','listing')),
  record_id uuid NOT NULL,
  mapped_by text NOT NULL REFERENCES "user",
  mapped_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,skill_key,record_kind,record_id)
);
GRANT SELECT, INSERT, DELETE ON career_skill_map TO nexus_app;
