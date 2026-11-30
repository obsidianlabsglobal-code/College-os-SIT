-- FC-030: a human decision on a covered bus delay. The class's teacher or the office accepts the delay as excused late or
-- excused absence for one exact attendance observation, or withdraws an earlier acceptance. Append-only: the latest row for
-- (class, student) is the decision in force, and it only counts while the latest mark is still the one it was made on.
CREATE TABLE class_bus_delay_decision (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  student_id text NOT NULL,
  mark_revision integer NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('excused_late','excused_absence','withdrawn')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  decided_by text NOT NULL REFERENCES "user",
  decided_role text NOT NULL CHECK (decided_role IN ('faculty','admin')),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,session_id,mark_revision,student_id) REFERENCES class_attendance_mark
);
CREATE INDEX class_bus_delay_decision_latest ON class_bus_delay_decision (institution_id,session_id,student_id,decided_at DESC,id DESC);
GRANT SELECT,INSERT ON class_bus_delay_decision TO nexus_app;
