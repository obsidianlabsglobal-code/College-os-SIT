-- Staff leave, class cover (substitution) and term end dates.

-- Term end: weekly classes are generated up to this date (inclusive) instead of a fixed 16 weeks. Set by the office or an HOD.
ALTER TABLE academic_term ADD COLUMN ends_on date;
GRANT UPDATE (ends_on) ON academic_term TO nexus_app;

-- The college's leave kinds and how many days of leave also need the principal. No row means the built-in defaults
-- (casual, on duty, earned, other; more than 3 days), which the college has not confirmed. Revisioned like the period plan.
CREATE TABLE staff_leave_policy (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  kinds text[] NOT NULL CHECK (cardinality(kinds) BETWEEN 1 AND 12),
  principal_after_days numeric(4,1) NOT NULL CHECK (principal_after_days BETWEEN 0.5 AND 60),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text NOT NULL REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT ON staff_leave_policy TO nexus_app;
GRANT UPDATE (kinds, principal_after_days, revision, updated_by, updated_at) ON staff_leave_policy TO nexus_app;

-- A teacher's leave request, or an absence the HOD records (requested_by is then the HOD and it starts approved).
-- The department is the teacher's at request time: the department owning most of the subjects they teach.
CREATE TABLE staff_leave (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  department_id uuid NOT NULL,
  kind text NOT NULL CHECK (length(btrim(kind)) BETWEEN 1 AND 40),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  half_day boolean NOT NULL DEFAULT false,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  needs_principal boolean NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','with_principal','approved','declined')),
  requested_by text NOT NULL REFERENCES "user",
  hod_by text REFERENCES "user",
  hod_note text CHECK (hod_note IS NULL OR length(hod_note) <= 500),
  hod_at timestamptz,
  principal_by text REFERENCES "user",
  principal_note text CHECK (principal_note IS NULL OR length(principal_note) <= 500),
  principal_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK (ends_on >= starts_on AND ends_on - starts_on < 60),
  CHECK (NOT half_day OR starts_on = ends_on),
  CHECK (state = 'pending' OR hod_at IS NOT NULL),
  CHECK (state <> 'with_principal' OR needs_principal)
);
CREATE INDEX staff_leave_dates ON staff_leave (institution_id,department_id,starts_on,ends_on);
CREATE INDEX staff_leave_teacher ON staff_leave (institution_id,account_id,starts_on DESC);
GRANT SELECT, INSERT ON staff_leave TO nexus_app;
GRANT UPDATE (state, hod_by, hod_note, hod_at, principal_by, principal_note, principal_at) ON staff_leave TO nexus_app;

-- The HOD's choice of who takes one class during an approved leave or absence. One active cover per class; replacing a
-- substitute ends the earlier row. While active, the substitute sees the class and may record its attendance (lib/academic-day.ts).
CREATE TABLE class_substitution (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  leave_id uuid NOT NULL,
  substitute_id text NOT NULL REFERENCES "user",
  assigned_by text NOT NULL REFERENCES "user",
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  ended_by text REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,session_id) REFERENCES class_session ON DELETE CASCADE,
  FOREIGN KEY (institution_id,leave_id) REFERENCES staff_leave,
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
CREATE UNIQUE INDEX class_substitution_active ON class_substitution (institution_id,session_id) WHERE ended_at IS NULL;
CREATE INDEX class_substitution_teacher ON class_substitution (institution_id,substitute_id) WHERE ended_at IS NULL;
GRANT SELECT, INSERT ON class_substitution TO nexus_app;
GRANT UPDATE (ended_at, ended_by) ON class_substitution TO nexus_app;
