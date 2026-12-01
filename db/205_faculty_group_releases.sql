-- FC-024 / CL-005: draft review and release inside a restricted faculty group. A member submits a text draft; each
-- change is a new revision. Other members comment, approve or ask for changes on a revision. The group owner releases
-- a revision once a member other than the author and the owner approved it and nobody's latest decision asks for
-- changes. Releases are numbered per draft and cannot be changed.
CREATE TABLE faculty_group_draft (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,group_id) REFERENCES faculty_group
);
CREATE INDEX faculty_group_draft_group ON faculty_group_draft (institution_id,group_id,created_at DESC);

CREATE TABLE faculty_group_draft_revision (
  institution_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,draft_id,revision),
  FOREIGN KEY (institution_id,draft_id) REFERENCES faculty_group_draft
);

-- Comments may repeat; each reviewer holds one decision (approve or changes) per revision, which they may change.
CREATE TABLE faculty_group_review (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  draft_id uuid NOT NULL,
  revision integer NOT NULL,
  reviewer_id text NOT NULL REFERENCES "user",
  kind text NOT NULL CHECK (kind IN ('comment','approve','changes')),
  comment text CHECK (comment IS NULL OR length(btrim(comment)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,draft_id,revision) REFERENCES faculty_group_draft_revision,
  CHECK (kind = 'approve' OR comment IS NOT NULL)
);
CREATE UNIQUE INDEX faculty_group_review_decision ON faculty_group_review (institution_id,draft_id,revision,reviewer_id) WHERE kind <> 'comment';

CREATE TABLE faculty_group_release (
  institution_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  revision integer NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  released_by text NOT NULL REFERENCES "user",
  released_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,draft_id,version),
  UNIQUE (institution_id,draft_id,revision),
  FOREIGN KEY (institution_id,draft_id,revision) REFERENCES faculty_group_draft_revision
);

-- Revisions and releases are immutable once written.
CREATE FUNCTION faculty_group_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'faculty group revisions and releases cannot be changed' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER faculty_group_release_immutable BEFORE UPDATE ON faculty_group_release FOR EACH ROW EXECUTE FUNCTION faculty_group_immutable();
CREATE TRIGGER faculty_group_revision_immutable BEFORE UPDATE ON faculty_group_draft_revision FOR EACH ROW EXECUTE FUNCTION faculty_group_immutable();

GRANT SELECT, INSERT ON faculty_group_draft, faculty_group_draft_revision, faculty_group_review, faculty_group_release TO nexus_app;
GRANT UPDATE (revision) ON faculty_group_draft TO nexus_app;
GRANT UPDATE (kind,comment,created_at) ON faculty_group_review TO nexus_app;
