-- VTU 2022 scheme defaults and a student's own semester results.

-- 1. The built-in attendance minimum is VTU's 85% per course (22OB 3.7(1)), not 75%. A college or subject value still wins.
CREATE OR REPLACE VIEW attendance_offering_target AS
  SELECT o.institution_id,o.id AS offering_id,coalesce(p.percent,mn.percent,85) AS target,(p.percent IS NULL) AS college_minimum
  FROM offering o
  LEFT JOIN LATERAL (SELECT percent FROM attendance_planning_target t WHERE (t.institution_id,t.offering_id)=(o.institution_id,o.id)
    ORDER BY revision DESC LIMIT 1) p ON true
  LEFT JOIN LATERAL (SELECT percent FROM attendance_minimum a WHERE a.institution_id=o.institution_id ORDER BY revision DESC LIMIT 1) mn ON true;

-- 2. Results a student copies from the VTU results page, one row per semester and course code. NEXUS grades them by the
-- VTU 2022 rules (lib/vtu-grades.ts) to show SGPA and CGPA. These are the student's own entries, seen only by them; they are
-- not an official record. external_marks NULL means absent from the exam.
CREATE TABLE student_result_entry (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  semester smallint NOT NULL CHECK (semester BETWEEN 1 AND 8),
  course_code text NOT NULL CHECK (course_code ~ '^[A-Z0-9]{2,15}$'),
  course_name text CHECK (course_name IS NULL OR length(btrim(course_name)) BETWEEN 1 AND 140),
  credits numeric(3,1) NOT NULL CHECK (credits >= 0 AND credits <= 20),
  internal_marks smallint NOT NULL CHECK (internal_marks BETWEEN 0 AND 50),
  external_marks smallint CHECK (external_marks IS NULL OR external_marks BETWEEN 0 AND 50),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,student_id,semester,course_code)
);
GRANT SELECT, INSERT, DELETE ON student_result_entry TO nexus_app;
GRANT UPDATE (course_name, credits, internal_marks, external_marks, updated_at) ON student_result_entry TO nexus_app;
