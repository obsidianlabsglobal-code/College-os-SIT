-- Staff documents (9 Dec). Named 999_zz_ so it sorts after 999_teacher_not_joined.sql (files apply in name order).
-- 1. A notice can carry up to three files (circulars, event details, timetables): PDF, Word, Excel, PowerPoint, a photo, CSV or text.
--    Readers are exactly the notice's readers; the files are stored here, privately, and always downloaded, never opened in the app.
-- 2. Assignments, hand-ins, course materials, faculty group files and research files take the same kinds of file as well as PDF and text.
CREATE TABLE notice_file (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  notice_id uuid NOT NULL,
  filename text NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 150),
  mime text NOT NULL CHECK (mime IN ('application/pdf','text/plain','text/csv','image/jpeg','image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.ms-powerpoint')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 4194304),
  size integer GENERATED ALWAYS AS (octet_length(bytes)) STORED,
  uploaded_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,notice_id) REFERENCES notice ON DELETE CASCADE
);
CREATE INDEX notice_file_notice ON notice_file (institution_id,notice_id);
GRANT SELECT, INSERT ON notice_file TO nexus_app;

ALTER TABLE attachment DROP CONSTRAINT attachment_mime_check,
  ADD CONSTRAINT attachment_mime_check CHECK (mime IN ('application/pdf','text/plain','text/csv','image/jpeg','image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.ms-powerpoint'));
ALTER TABLE course_resource_version DROP CONSTRAINT course_resource_version_mime_check,
  ADD CONSTRAINT course_resource_version_mime_check CHECK (mime IN ('application/pdf','text/plain','text/csv','image/jpeg','image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.ms-powerpoint'));
ALTER TABLE faculty_group_attachment DROP CONSTRAINT faculty_group_attachment_mime_check,
  ADD CONSTRAINT faculty_group_attachment_mime_check CHECK (mime IN ('application/pdf','text/plain','text/csv','image/jpeg','image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.ms-powerpoint'));
ALTER TABLE research_output DROP CONSTRAINT research_output_file_mime_check,
  ADD CONSTRAINT research_output_file_mime_check CHECK (file_mime IS NULL OR file_mime IN ('application/pdf','text/plain','text/csv','image/jpeg','image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.ms-powerpoint'));
ALTER TABLE research_contribution DROP CONSTRAINT research_contribution_file_mime_check,
  ADD CONSTRAINT research_contribution_file_mime_check CHECK (file_mime IS NULL OR file_mime IN ('application/pdf','text/plain','text/csv','image/jpeg','image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.ms-powerpoint'));
