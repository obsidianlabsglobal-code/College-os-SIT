-- Proctor diary (batch P). A mentor records dated meetings with each current mentee (mentor_assignment, db/021): the topic,
-- the action agreed, whether a parent was contacted and how, and a snapshot of the student's attendance and published
-- internal marks taken when the entry is saved, so later corrections do not rewrite what the mentor saw. No parent phone
-- numbers are stored. Once per semester the mentor writes a summary per mentee, which the department HOD can read.
CREATE TABLE proctor_meeting (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL,
  met_on date NOT NULL,
  topic text NOT NULL CHECK (length(btrim(topic)) BETWEEN 1 AND 300),
  agreed_action text NOT NULL CHECK (length(btrim(agreed_action)) BETWEEN 1 AND 1000),
  parent_contact text NOT NULL CHECK (parent_contact IN ('none','call','meeting','message')),
  attendance_present integer NOT NULL CHECK (attendance_present >= 0),
  attendance_recorded integer NOT NULL CHECK (attendance_recorded >= attendance_present),
  attendance_below integer NOT NULL CHECK (attendance_below >= 0),
  marks_courses integer NOT NULL CHECK (marks_courses >= 0),
  marks_low integer NOT NULL CHECK (marks_low BETWEEN 0 AND marks_courses),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,assignment_id) REFERENCES mentor_assignment
);
CREATE INDEX proctor_meeting_assignment ON proctor_meeting (institution_id,assignment_id,met_on);

CREATE TABLE proctor_summary (
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  semester smallint NOT NULL CHECK (semester BETWEEN 1 AND 10),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 2000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,assignment_id,semester),
  FOREIGN KEY (institution_id,assignment_id) REFERENCES mentor_assignment
);

GRANT SELECT, INSERT ON proctor_meeting, proctor_summary TO nexus_app;
GRANT UPDATE (summary,revision,recorded_by,recorded_at) ON proctor_summary TO nexus_app;
