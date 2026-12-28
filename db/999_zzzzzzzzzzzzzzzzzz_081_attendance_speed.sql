-- Attendance on 1,000 students: finding one course's classes read every class of the college, and the newest saved roll was looked up once
-- for every mark instead of once for every class. Same rows and columns as before (tests/speed-queries.test.ts); nothing is stored twice.
CREATE INDEX IF NOT EXISTS class_session_offering ON class_session (institution_id,offering_id,lower(slot));

CREATE OR REPLACE VIEW attendance_latest_mark AS SELECT s.institution_id,s.offering_id,s.id AS session_id,lower(s.slot) AS held_at,m.student_id,m.status
  FROM class_session s
  CROSS JOIN LATERAL (SELECT max(v.revision) AS revision FROM class_attendance_revision v WHERE v.institution_id=s.institution_id AND v.session_id=s.id) latest
  JOIN class_attendance_mark m ON m.institution_id=s.institution_id AND m.session_id=s.id AND m.revision=latest.revision
  WHERE s.state='conducted';
