-- AD-005: a college-record name correction. One office member requests it with a reason; a second office member or the
-- principal approves or rejects it. An approved name is kept for this college beside the shared sign-in account's name.
CREATE TABLE name_correction (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  old_name text NOT NULL CHECK (length(old_name) BETWEEN 1 AND 200),
  new_name text NOT NULL CHECK (length(btrim(new_name)) BETWEEN 2 AND 120),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  requested_by text NOT NULL REFERENCES "user",
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','rejected')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 300),
  PRIMARY KEY (institution_id,id),
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((state = 'requested') = (decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL))
);
CREATE UNIQUE INDEX name_correction_one_open ON name_correction (institution_id,account_id) WHERE state = 'requested';
GRANT SELECT, INSERT ON name_correction TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason) ON name_correction TO nexus_app;

CREATE TABLE record_name (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  correction_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id),
  FOREIGN KEY (institution_id,correction_id) REFERENCES name_correction
);
GRANT SELECT, INSERT ON record_name TO nexus_app;
GRANT UPDATE (name,correction_id,updated_at) ON record_name TO nexus_app;
