-- VTU degree requirements a student keeps a record of (10 Dec). Named 999_zzzz_ so it sorts after 999_zzz_vtu_results.sql.
-- 1. AICTE activity points: VTU 2022 regulation 6.9.1 needs 100 points (75 for lateral entry, 50 for transfer into the
--    5th semester) before the 8th-semester grade card and the degree are released.
-- 2. Internships and projects: the mandatory internship, the mini project and the final-year project (22OB 3.2.3, 7.5).
-- A student adds an entry with proof; a teacher of theirs, their class mentor, their HOD, the principal or the office checks
-- it and approves (with the points awarded) or sends it back with a reason. Proof files stay private to those people.
CREATE TABLE student_record_entry (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  kind text NOT NULL CHECK (kind IN ('activity','internship','mini_project','project')),
  category text NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 80),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  organisation text CHECK (organisation IS NULL OR length(btrim(organisation)) BETWEEN 1 AND 160),
  guide text CHECK (guide IS NULL OR length(btrim(guide)) BETWEEN 1 AND 120),
  started_on date NOT NULL,
  ended_on date,
  hours smallint CHECK (hours IS NULL OR hours BETWEEN 1 AND 2000),
  points_claimed smallint CHECK (points_claimed IS NULL OR points_claimed BETWEEN 1 AND 100),
  points_awarded smallint CHECK (points_awarded IS NULL OR points_awarded BETWEEN 0 AND 100),
  details text CHECK (details IS NULL OR length(details) <= 2000),
  proof_filename text CHECK (proof_filename IS NULL OR length(btrim(proof_filename)) BETWEEN 1 AND 150),
  proof_mime text CHECK (proof_mime IS NULL OR proof_mime IN ('application/pdf','image/jpeg','image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword')),
  proof_bytes bytea CHECK (proof_bytes IS NULL OR octet_length(proof_bytes) BETWEEN 1 AND 4194304),
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','approved','returned','withdrawn')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  CHECK (ended_on IS NULL OR ended_on >= started_on),
  CHECK ((proof_filename IS NULL) = (proof_bytes IS NULL) AND (proof_mime IS NULL) = (proof_bytes IS NULL)),
  CHECK (state <> 'approved' OR (decided_by IS NOT NULL AND (kind <> 'activity' OR points_awarded IS NOT NULL))),
  CHECK (state <> 'returned' OR decision_note IS NOT NULL)
);
CREATE INDEX student_record_entry_student ON student_record_entry (institution_id,student_id,kind);
CREATE INDEX student_record_entry_waiting ON student_record_entry (institution_id,state) WHERE state='submitted';
GRANT SELECT, INSERT ON student_record_entry TO nexus_app;
GRANT UPDATE (state,points_awarded,decided_by,decided_at,decision_note) ON student_record_entry TO nexus_app;

-- The student's own activity points target: 100 (regular), 75 (lateral entry) or 50 (transfer into the 5th semester).
CREATE TABLE student_points_target (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  target smallint NOT NULL CHECK (target IN (100,75,50)),
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,student_id)
);
GRANT SELECT, INSERT ON student_points_target TO nexus_app;
GRANT UPDATE (target,set_at) ON student_points_target TO nexus_app;
