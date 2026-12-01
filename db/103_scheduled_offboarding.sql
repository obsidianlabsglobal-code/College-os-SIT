-- ID-009: the office schedules the day a person's access ends (end of contract, end of course). The worker ends their
-- memberships, rosters and mentoring on that day, the same effects as an office offboard. Scheduling is audited as the
-- admin; the worker records the time it ran in done_at (the worker never writes the audit log).
CREATE TABLE account_expiry (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  ends_on date NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  set_by text NOT NULL REFERENCES "user",
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  done_at timestamptz,
  PRIMARY KEY (institution_id,account_id)
);
GRANT SELECT, INSERT, DELETE ON account_expiry TO nexus_app;
GRANT UPDATE (ends_on,reason,set_by,set_at) ON account_expiry TO nexus_app;
GRANT SELECT ON account_expiry, institution TO nexus_worker;
GRANT UPDATE (done_at) ON account_expiry TO nexus_worker;
GRANT SELECT, UPDATE (ended_at) ON membership, roster, mentor_assignment TO nexus_worker;
