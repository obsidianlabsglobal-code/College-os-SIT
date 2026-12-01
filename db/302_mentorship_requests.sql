-- SL-014: a student asks for a mentor, optionally naming a published mentor, with a reason. The office decides any request;
-- a named mentor decides requests naming them. Approval is a person's decision with a note and starts the mentoring pairing
-- (mentor_assignment, FC-016), ending any earlier one. One open request per student.
CREATE TABLE mentorship_request (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  mentor_id text REFERENCES "user",
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','declined','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_note text CHECK (length(btrim(decision_note)) BETWEEN 1 AND 300),
  assignment_id uuid,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,assignment_id) REFERENCES mentor_assignment,
  CHECK (mentor_id IS NULL OR mentor_id <> student_id),
  CHECK ((state IN ('approved','declined')) = (decided_at IS NOT NULL AND decided_by IS NOT NULL AND decision_note IS NOT NULL)),
  CHECK ((state = 'approved') = (assignment_id IS NOT NULL))
);
CREATE UNIQUE INDEX mentorship_request_open ON mentorship_request (institution_id,student_id) WHERE state='pending';
CREATE INDEX mentorship_request_mentor ON mentorship_request (institution_id,mentor_id,state);
GRANT SELECT, INSERT ON mentorship_request TO nexus_app;
GRANT UPDATE (mentor_id,state,decided_by,decided_at,decision_note,assignment_id) ON mentorship_request TO nexus_app;
