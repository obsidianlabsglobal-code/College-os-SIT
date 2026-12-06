-- Staff join links (QR codes): faculty, HOD, principal and office staff sign in with their own account (email code or
-- Google), then ask for their role. Nothing is granted until a current office member (admin) of the college approves.
CREATE TABLE staff_join_request (
  institution_id uuid REFERENCES institution NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  role text NOT NULL CHECK (role IN ('faculty','hod','principal','admin')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  designation text CHECK (designation IS NULL OR length(btrim(designation)) BETWEEN 1 AND 80),
  department_id uuid,
  sections uuid[] NOT NULL DEFAULT '{}',
  mentor_section_id uuid,
  phone text CHECK (phone IS NULL OR phone ~ '^\+?[0-9 ]{7,16}$'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected')),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 300),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK ((state = 'pending') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (state <> 'rejected' OR reason IS NOT NULL),
  CHECK (role <> 'hod' OR department_id IS NOT NULL),
  CHECK (cardinality(sections) <= 12)
);
CREATE UNIQUE INDEX staff_join_request_open ON staff_join_request (institution_id,account_id,role) WHERE state = 'pending';
CREATE INDEX staff_join_request_pending ON staff_join_request (institution_id,created_at) WHERE state = 'pending';
GRANT SELECT, INSERT ON staff_join_request TO nexus_app;
GRANT UPDATE (state,reason,decided_by,decided_at) ON staff_join_request TO nexus_app;
