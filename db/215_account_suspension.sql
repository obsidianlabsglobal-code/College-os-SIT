-- ID-009: the office suspends a member's access in its institution for a while, with a reason and an optional end date,
-- and reinstates it. Memberships, rosters, grants and records are kept untouched; while a row here is not lifted, the
-- person's workspaces in that institution are withheld (lib/scope.ts), so existing sessions stop working at once.
-- Suspending and reinstating are audited as the admin; the worker lifts a suspension whose end date has come and
-- records only lifted_at (the worker never writes the audit log). Rows are kept as history.
CREATE TABLE IF NOT EXISTS account_suspension (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  until date,
  suspended_by text NOT NULL REFERENCES "user",
  suspended_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lifted_at timestamptz,
  lifted_by text REFERENCES "user",
  CHECK (suspended_by <> account_id),
  CHECK (lifted_by IS NULL OR lifted_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS account_suspension_current ON account_suspension (institution_id,account_id) WHERE lifted_at IS NULL;
CREATE INDEX IF NOT EXISTS account_suspension_due ON account_suspension (until) WHERE lifted_at IS NULL AND until IS NOT NULL;
GRANT SELECT, INSERT ON account_suspension TO nexus_app;
GRANT UPDATE (lifted_at,lifted_by) ON account_suspension TO nexus_app;
GRANT SELECT ON account_suspension TO nexus_worker;
GRANT UPDATE (lifted_at) ON account_suspension TO nexus_worker;
