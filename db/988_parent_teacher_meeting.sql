-- Department-run parent–teacher meetings (batch P). The section's class mentor (section_mentor, db/070) or the HOD of a
-- department teaching the section schedules a meeting for the section; afterwards they record, per student, attended /
-- not attended / rescheduled with an optional note. Students on the section's rolls see upcoming meetings on Today.
-- Separate from guardian_meeting (guardian-requested, db/840): no guardian account is needed.
CREATE TABLE parent_teacher_meeting (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  place text NOT NULL CHECK (length(btrim(place)) BETWEEN 1 AND 160),
  agenda text NOT NULL CHECK (length(btrim(agenda)) BETWEEN 1 AND 1000),
  scheduled_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,section_id) REFERENCES section
);
CREATE INDEX parent_teacher_meeting_section ON parent_teacher_meeting (institution_id,section_id,starts_at);

CREATE TABLE parent_teacher_outcome (
  institution_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  status text NOT NULL CHECK (status IN ('attended','not_attended','rescheduled')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,meeting_id,student_id),
  FOREIGN KEY (institution_id,meeting_id) REFERENCES parent_teacher_meeting
);

GRANT SELECT, INSERT ON parent_teacher_meeting, parent_teacher_outcome TO nexus_app;
GRANT UPDATE (status,note,revision,recorded_by,recorded_at) ON parent_teacher_outcome TO nexus_app;
