-- SL-017: campus-wide discussions (club_id NULL; current students, teachers and the office post; the office moderates) and
-- club discussions (active club members post; current club leads and officers, or the office, moderate). Students report a
-- post they can read, in these spaces or in a course discussion (db/125); the post's moderator resolves the report by hiding
-- the post with a reason or keeping it with a note. One open report per post and reporter.
CREATE TABLE community_discussion (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  club_id uuid,
  thread_id uuid,
  author_id text NOT NULL REFERENCES "user",
  author_role text NOT NULL CHECK (author_role IN ('student','faculty','admin')),
  title text CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  hidden_at timestamptz,
  hidden_by text REFERENCES "user",
  hidden_reason text CHECK (length(btrim(hidden_reason)) BETWEEN 1 AND 300),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id) REFERENCES institution,
  FOREIGN KEY (institution_id,club_id) REFERENCES club,
  FOREIGN KEY (institution_id,thread_id) REFERENCES community_discussion,
  CHECK ((thread_id IS NULL)=(title IS NOT NULL)),
  CHECK ((hidden_at IS NULL)=(hidden_by IS NULL) AND (hidden_at IS NULL)=(hidden_reason IS NULL))
);
CREATE INDEX community_discussion_space ON community_discussion (institution_id,club_id,created_at DESC);
CREATE INDEX community_discussion_thread ON community_discussion (institution_id,thread_id,created_at);
GRANT SELECT, INSERT ON community_discussion TO nexus_app;
GRANT UPDATE (hidden_at,hidden_by,hidden_reason) ON community_discussion TO nexus_app;

CREATE TABLE discussion_report (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  course_post_id uuid,
  community_post_id uuid,
  reporter_id text NOT NULL REFERENCES "user",
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text CHECK (outcome IN ('hidden','kept')),
  resolved_by text REFERENCES "user",
  resolved_at timestamptz,
  resolution_note text CHECK (length(btrim(resolution_note)) BETWEEN 1 AND 300),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,course_post_id) REFERENCES course_discussion,
  FOREIGN KEY (institution_id,community_post_id) REFERENCES community_discussion,
  CHECK (num_nonnulls(course_post_id,community_post_id)=1),
  CHECK ((outcome IS NULL)=(resolved_by IS NULL) AND (outcome IS NULL)=(resolved_at IS NULL) AND (outcome IS NULL)=(resolution_note IS NULL))
);
CREATE UNIQUE INDEX discussion_report_open ON discussion_report (institution_id,coalesce(course_post_id,community_post_id),reporter_id) WHERE outcome IS NULL;
GRANT SELECT, INSERT ON discussion_report TO nexus_app;
GRANT UPDATE (outcome,resolved_by,resolved_at,resolution_note) ON discussion_report TO nexus_app;
