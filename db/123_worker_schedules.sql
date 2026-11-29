-- AI-013: recurring worker schedules kept in the database instead of a per-process timer. Each due schedule is claimed
-- with SKIP LOCKED and its next run is set in the same statement, so several workers or a restart never run it twice
-- in one interval. Schedules hold no tenant data; outcomes are counts only.
CREATE TABLE worker_schedule (
  key text PRIMARY KEY,
  title text NOT NULL,
  every interval NOT NULL CHECK (every >= interval '1 minute'),
  next_run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_outcome text CHECK (last_outcome IN ('succeeded','failed')),
  last_count integer CHECK (last_count >= 0)
);
INSERT INTO worker_schedule (key,title,every) VALUES
  ('retention','Remove short-lived personal data past its keep period','1 hour'),
  ('scheduled-ends','End access whose end date has come','1 hour');

GRANT SELECT ON worker_schedule TO nexus_app;
GRANT SELECT ON worker_schedule TO nexus_worker;
GRANT UPDATE (next_run_at,last_started_at,last_finished_at,last_outcome,last_count) ON worker_schedule TO nexus_worker;
