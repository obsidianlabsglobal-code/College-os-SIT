-- PL-010: a student's knowledge hub. Private collections of references: course materials, published notices and approved
-- policies the student can read (access re-checked on every read), and outside links the student adds. Tags support search.
CREATE TABLE knowledge_collection (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,student_id,id)
);
CREATE UNIQUE INDEX knowledge_collection_live_name ON knowledge_collection (institution_id,student_id,lower(btrim(name))) WHERE removed_at IS NULL;

CREATE TABLE knowledge_reference (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL,
  collection_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('material','notice','policy','link')),
  resource_id uuid,
  notice_id uuid,
  policy_id uuid,
  url text CHECK (url IS NULL OR (length(url) <= 500 AND url ~ '^https?://[^[:space:]]+$')),
  title text CHECK (title IS NULL OR length(btrim(title)) BETWEEN 1 AND 160),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,student_id,collection_id) REFERENCES knowledge_collection (institution_id,student_id,id),
  FOREIGN KEY (institution_id,resource_id) REFERENCES course_resource,
  FOREIGN KEY (institution_id,notice_id) REFERENCES notice,
  FOREIGN KEY (institution_id,policy_id) REFERENCES policy,
  CHECK (num_nonnulls(resource_id,notice_id,policy_id,url) = 1),
  CHECK ((kind = 'material') = (resource_id IS NOT NULL)),
  CHECK ((kind = 'notice') = (notice_id IS NOT NULL)),
  CHECK ((kind = 'policy') = (policy_id IS NOT NULL)),
  CHECK ((kind = 'link') = (url IS NOT NULL AND title IS NOT NULL))
);
CREATE UNIQUE INDEX knowledge_reference_live ON knowledge_reference
  (institution_id,collection_id,kind,(coalesce(resource_id,notice_id,policy_id)::text),(coalesce(url,''))) WHERE removed_at IS NULL;
CREATE INDEX knowledge_reference_student ON knowledge_reference (institution_id,student_id,created_at DESC);

CREATE TABLE knowledge_tag (
  institution_id uuid NOT NULL,
  reference_id uuid NOT NULL,
  tag text NOT NULL CHECK (tag ~ '^[a-z0-9][a-z0-9 -]{0,29}$'),
  PRIMARY KEY (institution_id,reference_id,tag),
  FOREIGN KEY (institution_id,reference_id) REFERENCES knowledge_reference
);

GRANT SELECT, INSERT ON knowledge_collection, knowledge_reference, knowledge_tag TO nexus_app;
GRANT UPDATE (name, removed_at) ON knowledge_collection TO nexus_app;
GRANT UPDATE (note, removed_at) ON knowledge_reference TO nexus_app;
GRANT DELETE ON knowledge_tag TO nexus_app;
