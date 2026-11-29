-- SL-017: course discussions. Students and teachers on a course's active roster start threads and reply. A teacher on
-- the course moderates by hiding a post with a reason; the text stays for the teacher and the reason is kept.
CREATE TABLE course_discussion (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  thread_id uuid,
  author_id text NOT NULL REFERENCES "user",
  author_role text NOT NULL CHECK (author_role IN ('student','faculty')),
  title text CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  hidden_at timestamptz,
  hidden_by text REFERENCES "user",
  hidden_reason text CHECK (length(btrim(hidden_reason)) BETWEEN 1 AND 300),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  FOREIGN KEY (institution_id,thread_id) REFERENCES course_discussion,
  CHECK ((thread_id IS NULL)=(title IS NOT NULL)),
  CHECK ((hidden_at IS NULL)=(hidden_by IS NULL) AND (hidden_at IS NULL)=(hidden_reason IS NULL))
);
CREATE INDEX course_discussion_offering ON course_discussion (institution_id,offering_id,created_at DESC);
CREATE INDEX course_discussion_thread ON course_discussion (institution_id,thread_id,created_at);
GRANT SELECT, INSERT ON course_discussion TO nexus_app;
GRANT UPDATE (hidden_at,hidden_by,hidden_reason) ON course_discussion TO nexus_app;
