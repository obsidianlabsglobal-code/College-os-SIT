-- Timetable upload: a teacher, HOD, principal or the office uploads a timetable file (Excel, Word, CSV, PDF or, when a reader
-- is set up, a photo) for one class. The file itself is never stored: only the checked draft (which subject, teacher and
-- batch sits in which day and period). A teacher's upload waits here for the HOD, principal or office to check and save.
-- Saving replaces the class's coming weekly classes; what it replaced is recorded so "Undo" can put the previous week back.
CREATE TABLE timetable_upload (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL,
  file_name text NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 200),
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  state text NOT NULL CHECK (state IN ('waiting','saved','undone','dismissed')),
  uploaded_by text NOT NULL REFERENCES "user",
  uploaded_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  saved_by text REFERENCES "user",
  saved_at timestamptz,
  -- What saving changed, for Undo: classes it cancelled, drafts it removed (their full rows), the weekly series it added,
  -- and the college's period plan before, when saving switched the college to the file's period times.
  replaced uuid[] NOT NULL DEFAULT '{}',
  removed_drafts jsonb NOT NULL DEFAULT '[]',
  created_series uuid[] NOT NULL DEFAULT '{}',
  previous_periods jsonb,
  periods_revision integer,
  closed_by text REFERENCES "user",
  closed_at timestamptz,
  PRIMARY KEY (institution_id, id),
  FOREIGN KEY (institution_id, section_id) REFERENCES section,
  CHECK ((state = 'saved' OR state = 'undone') = (saved_at IS NOT NULL)),
  CHECK ((saved_at IS NULL) = (saved_by IS NULL)),
  CHECK ((state IN ('undone','dismissed')) = (closed_at IS NOT NULL)),
  CHECK ((closed_at IS NULL) = (closed_by IS NULL))
);
CREATE INDEX timetable_upload_section ON timetable_upload (institution_id, section_id, created_at DESC);
GRANT SELECT, INSERT ON timetable_upload TO nexus_app;
GRANT UPDATE (state, file_name, saved_by, saved_at, replaced, removed_drafts, created_series, previous_periods, periods_revision, closed_by, closed_at, draft)
  ON timetable_upload TO nexus_app;
