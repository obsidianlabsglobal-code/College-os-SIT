-- SA-016 / SA-007: eligibility for the semester-end examination (SEE) per course offering.
-- The rule values (CIE maximum and minimum share, attendance minimum, condonation band) are NOT confirmed university facts:
-- they are per-scheme, revisioned values the office or a department head sets, marked confirmed only with a source.
-- A department head reviews the computed list and freezes it once per offering; the snapshot below is what was frozen.
CREATE TABLE see_eligibility_rule (
  institution_id uuid NOT NULL,
  scheme_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  cie_max_marks smallint NOT NULL CHECK (cie_max_marks BETWEEN 1 AND 200),
  cie_min_percent smallint NOT NULL CHECK (cie_min_percent BETWEEN 0 AND 100),
  attendance_min_percent smallint NOT NULL CHECK (attendance_min_percent BETWEEN 1 AND 100),
  condonation_floor_percent smallint NOT NULL CHECK (condonation_floor_percent BETWEEN 0 AND 100),
  confirmed boolean NOT NULL DEFAULT false,
  source text CHECK (source IS NULL OR length(btrim(source)) BETWEEN 1 AND 300),
  set_by text NOT NULL REFERENCES "user",
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,scheme_id,revision),
  FOREIGN KEY (institution_id,scheme_id) REFERENCES academic_scheme,
  CHECK (condonation_floor_percent <= attendance_min_percent),
  CHECK (NOT confirmed OR source IS NOT NULL)
);

-- SA-007: attendance condonation. The student (or their mentor) asks per course with a reason while attendance is inside the
-- condonation band; the course's department head recommends or declines; the principal approves or declines a recommendation.
CREATE TABLE attendance_condonation (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  requested_by text NOT NULL REFERENCES "user",
  requester_role text NOT NULL CHECK (requester_role IN ('student','mentor')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  attendance_percent numeric(4,1) NOT NULL CHECK (attendance_percent BETWEEN 0 AND 100),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','recommended','approved','declined')),
  hod_by text REFERENCES "user",
  hod_at timestamptz,
  hod_reason text CHECK (hod_reason IS NULL OR length(btrim(hod_reason)) BETWEEN 1 AND 500),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK ((hod_at IS NULL) = (hod_by IS NULL) AND (hod_at IS NULL) = (hod_reason IS NULL)),
  CHECK ((decided_at IS NULL) = (decided_by IS NULL) AND (decided_at IS NULL) = (decision_reason IS NULL)),
  CHECK (state <> 'requested' OR (hod_at IS NULL AND decided_at IS NULL)),
  CHECK (state <> 'recommended' OR (hod_at IS NOT NULL AND decided_at IS NULL)),
  CHECK (state <> 'approved' OR decided_at IS NOT NULL),
  CHECK (state <> 'declined' OR hod_at IS NOT NULL),
  CHECK (decided_at IS NULL OR hod_at IS NOT NULL)
);
CREATE UNIQUE INDEX attendance_condonation_open ON attendance_condonation (institution_id,offering_id,student_id) WHERE state <> 'declined';

CREATE TABLE see_eligibility_freeze (
  institution_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  scheme_id uuid NOT NULL,
  rule_revision integer NOT NULL,
  frozen_by text NOT NULL REFERENCES "user",
  frozen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,offering_id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  FOREIGN KEY (institution_id,scheme_id,rule_revision) REFERENCES see_eligibility_rule
);
CREATE TABLE see_eligibility_entry (
  institution_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  status text NOT NULL CHECK (status IN ('eligible','not_eligible')),
  condoned boolean NOT NULL DEFAULT false,
  cie_percent numeric(4,1) CHECK (cie_percent BETWEEN 0 AND 100),
  attendance_percent numeric(4,1) CHECK (attendance_percent BETWEEN 0 AND 100),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  PRIMARY KEY (institution_id,offering_id,student_id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES see_eligibility_freeze
);

GRANT SELECT, INSERT ON see_eligibility_rule, attendance_condonation, see_eligibility_freeze, see_eligibility_entry TO nexus_app;
GRANT UPDATE (state,hod_by,hod_at,hod_reason,decided_by,decided_at,decision_reason) ON attendance_condonation TO nexus_app;
