-- FC-024: private attachments, abstract-only release and review-turnaround metrics for restricted faculty groups.

-- A member attaches one PDF or UTF-8 text file to a post or to a draft revision when writing it. Files are kept privately in
-- the database and served only through an access-checked download for current members. Attachments cannot be changed.
CREATE TABLE faculty_group_attachment (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  post_id uuid,
  draft_id uuid,
  revision integer,
  filename text NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 150),
  mime text NOT NULL CHECK (mime IN ('application/pdf','text/plain')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 4194304),
  uploaded_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,group_id) REFERENCES faculty_group ON DELETE CASCADE,
  FOREIGN KEY (institution_id,post_id) REFERENCES faculty_group_post ON DELETE CASCADE,
  FOREIGN KEY (institution_id,draft_id,revision) REFERENCES faculty_group_draft_revision ON DELETE CASCADE,
  CHECK ((post_id IS NOT NULL) <> (draft_id IS NOT NULL)),
  CHECK ((draft_id IS NULL) = (revision IS NULL))
);
CREATE UNIQUE INDEX faculty_group_attachment_post ON faculty_group_attachment (institution_id,post_id) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX faculty_group_attachment_revision ON faculty_group_attachment (institution_id,draft_id,revision) WHERE draft_id IS NOT NULL;
CREATE INDEX faculty_group_attachment_group ON faculty_group_attachment (institution_id,group_id);
CREATE TRIGGER faculty_group_attachment_immutable BEFORE UPDATE ON faculty_group_attachment FOR EACH ROW EXECUTE FUNCTION faculty_group_immutable();
GRANT SELECT, INSERT ON faculty_group_attachment TO nexus_app;

-- The owner releases a version in full, or as an abstract only. An abstract-only version shows its abstract to every member;
-- its text and files stay with the draft's author, the owner and members who reviewed the draft. Releases stay immutable.
ALTER TABLE faculty_group_release
  ADD COLUMN kind text NOT NULL DEFAULT 'full' CHECK (kind IN ('full','abstract')),
  ADD COLUMN abstract text CHECK (abstract IS NULL OR length(btrim(abstract)) BETWEEN 1 AND 1500),
  ADD CONSTRAINT faculty_group_release_abstract CHECK ((kind = 'abstract') = (abstract IS NOT NULL));
CREATE INDEX faculty_group_release_abstract_only ON faculty_group_release (institution_id,draft_id) WHERE kind = 'abstract';

-- When a reviewer first recorded a review on a revision. A changed decision updates created_at but never first_at, so the
-- time from a review request (a new revision) to its first review stays as recorded.
ALTER TABLE faculty_group_review ADD COLUMN first_at timestamptz;
UPDATE faculty_group_review SET first_at = created_at;
ALTER TABLE faculty_group_review ALTER COLUMN first_at SET DEFAULT clock_timestamp(), ALTER COLUMN first_at SET NOT NULL;
CREATE INDEX faculty_group_review_first ON faculty_group_review (institution_id,draft_id,revision,first_at);
