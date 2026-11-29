-- Research and invention portfolio (INV-001..015). Each run measures one experiment's baseline against its prototype
-- from records the caller may already read, and stores aggregate numbers only (counts, rates, durations; never names).
-- Decisions to retain, revise or stop a hypothesis are recorded separately by the office or principal.
CREATE TABLE innovation_measurement (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  experiment text NOT NULL CHECK (experiment ~ '^INV-[0-9]{3}$'),
  experiment_version integer NOT NULL CHECK (experiment_version > 0),
  actor_id text NOT NULL REFERENCES "user",
  actor_role text NOT NULL,
  input jsonb NOT NULL CHECK (jsonb_typeof(input)='object'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
  sample_size integer NOT NULL CHECK (sample_size >= 0),
  tools text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX innovation_measurement_experiment ON innovation_measurement (institution_id,experiment,created_at DESC);

CREATE TABLE innovation_decision (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  measurement_id uuid NOT NULL,
  experiment text NOT NULL CHECK (experiment ~ '^INV-[0-9]{3}$'),
  decision text NOT NULL CHECK (decision IN ('retain','revise','stop')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 1000),
  decided_by text NOT NULL REFERENCES "user",
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,measurement_id),
  FOREIGN KEY (institution_id,measurement_id) REFERENCES innovation_measurement
);

-- Opt-in for experiments whose prototype involves a person's own records. Withdrawal ends inclusion at once.
CREATE TABLE innovation_participation (
  institution_id uuid NOT NULL REFERENCES institution,
  experiment text NOT NULL CHECK (experiment ~ '^INV-[0-9]{3}$'),
  account_id text NOT NULL REFERENCES "user",
  role text NOT NULL,
  opted_in_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,experiment,account_id,role)
);

GRANT SELECT, INSERT ON innovation_measurement, innovation_decision, innovation_participation TO nexus_app;
GRANT UPDATE (opted_in_at,withdrawn_at) ON innovation_participation TO nexus_app;
