-- 1. A second and later try at a subject, beside the first one. student_result_entry keeps the first try, one row for a semester and subject code, exactly as
--    before: the previous build saves to it by that same key and shows it as it always did. Like the first, a later try is the student's own entry, read by nobody else.
ALTER TABLE student_result_entry ADD UNIQUE (institution_id,student_id,id);
CREATE TABLE student_result_attempt (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  entry_id uuid NOT NULL,
  attempt smallint NOT NULL CHECK (attempt BETWEEN 2 AND 12),
  internal_marks smallint NOT NULL CHECK (internal_marks BETWEEN 0 AND 50),
  -- NULL means absent from the exam, as in the first try.
  external_marks smallint CHECK (external_marks IS NULL OR external_marks BETWEEN 0 AND 50),
  review_by date,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,student_id,entry_id,attempt),
  -- The previous build removes a subject without knowing of later tries: they go with it.
  FOREIGN KEY (institution_id,student_id,entry_id) REFERENCES student_result_entry (institution_id,student_id,id) ON DELETE CASCADE
);
GRANT SELECT, INSERT, DELETE ON student_result_attempt TO nexus_app;
GRANT UPDATE (internal_marks, external_marks, review_by, updated_at) ON student_result_attempt TO nexus_app;

-- 2. The last date to apply for a photocopy or a revaluation, as the student read it in the university's notice.
ALTER TABLE student_result_entry ADD COLUMN review_by date;
GRANT UPDATE (review_by) ON student_result_entry TO nexus_app;

-- Before the row of student_result_entry (235), so that each table's own rows are counted and removed by its own rule.
INSERT INTO erasure_rule (position,table_name,key,how,part,condition,change) VALUES
  (234,'student_result_attempt','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL);
