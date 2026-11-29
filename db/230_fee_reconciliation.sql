-- AD-013: fee reconciliation. The office records a fee for a student; the principal approves or declines it with a reason.
-- The office imports a fictional fee-system transaction file; each line is matched to a student (by USN) and an approved
-- fee record (by fee code), or flagged as unknown, duplicate or an amount mismatch for the office to resolve with a reason.
-- Students read only their own approved fees and reconciled payments. NEXUS moves no money and sends nothing.
CREATE TABLE fee_record (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 100 AND 100000000000),
  due_on date NOT NULL,
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','declined')),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  CHECK ((state='proposed') = (decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)),
  CHECK (decided_by IS NULL OR decided_by <> recorded_by)
);
CREATE UNIQUE INDEX fee_record_code ON fee_record (institution_id,student_id,code) WHERE state <> 'declined';
CREATE TABLE fee_import (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  file_name text NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 120),
  line_count integer NOT NULL CHECK (line_count BETWEEN 1 AND 200),
  imported_by text NOT NULL REFERENCES "user",
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE TABLE fee_import_line (
  institution_id uuid NOT NULL,
  import_id uuid NOT NULL,
  line integer NOT NULL CHECK (line BETWEEN 2 AND 201),
  transaction_ref text NOT NULL CHECK (transaction_ref ~ '^[A-Z0-9][A-Z0-9/_-]{1,63}$'),
  usn text NOT NULL CHECK (usn ~ '^[A-Z0-9]{6,16}$'),
  fee_code text NOT NULL CHECK (fee_code ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 100000000000),
  paid_on date NOT NULL,
  student_id text REFERENCES "user",
  fee_record_id uuid,
  result text NOT NULL CHECK (result IN ('matched','unknown_student','unknown_record','duplicate','amount_mismatch')),
  resolution text CHECK (resolution IN ('applied','excluded')),
  applied_record_id uuid,
  resolution_reason text CHECK (resolution_reason IS NULL OR length(btrim(resolution_reason)) BETWEEN 1 AND 500),
  resolved_by text REFERENCES "user",
  resolved_at timestamptz,
  PRIMARY KEY (institution_id,import_id,line),
  FOREIGN KEY (institution_id,import_id) REFERENCES fee_import,
  FOREIGN KEY (institution_id,fee_record_id) REFERENCES fee_record,
  FOREIGN KEY (institution_id,applied_record_id) REFERENCES fee_record,
  CHECK (result NOT IN ('matched','amount_mismatch') OR fee_record_id IS NOT NULL),
  CHECK (result <> 'matched' OR resolution IS NULL),
  CHECK ((resolution IS NULL) = (resolution_reason IS NULL AND resolved_by IS NULL AND resolved_at IS NULL)),
  CHECK ((resolution = 'applied') = (applied_record_id IS NOT NULL)),
  CHECK (result <> 'duplicate' OR resolution IS DISTINCT FROM 'applied')
);
CREATE INDEX fee_import_line_reference ON fee_import_line (institution_id,transaction_ref);
CREATE INDEX fee_import_line_record ON fee_import_line (institution_id,fee_record_id);
CREATE INDEX fee_import_line_applied ON fee_import_line (institution_id,applied_record_id) WHERE applied_record_id IS NOT NULL;
GRANT SELECT, INSERT ON fee_record, fee_import, fee_import_line TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason) ON fee_record TO nexus_app;
GRANT UPDATE (resolution,applied_record_id,resolution_reason,resolved_by,resolved_at) ON fee_import_line TO nexus_app;
