-- SA-016: the exam cell records each student's registration for an external (university) sitting, as the university
-- confirms it: registered, fee paid, hall ticket issued, or not eligible with a reason. The student sees their own.
CREATE TABLE exam_registration (
  institution_id uuid NOT NULL,
  sitting_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  status text NOT NULL CHECK (status IN ('registered','fee_paid','hall_ticket','not_eligible')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  updated_by text NOT NULL REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,sitting_id,student_id),
  FOREIGN KEY (institution_id,sitting_id) REFERENCES exam_sitting,
  CHECK (status <> 'not_eligible' OR note IS NOT NULL)
);
GRANT SELECT, INSERT ON exam_registration TO nexus_app;
GRANT UPDATE (status,note,updated_by,updated_at) ON exam_registration TO nexus_app;
