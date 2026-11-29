-- AURA catalog agents (AGEX, AGOF, AGCM, AGCP): one run per prepared preview. Each agent is a versioned registry entry in
-- lib/aura/agents; tools read through existing access-checked domain services and every write waits for the run owner's
-- confirmation in the same workspace. A read-only run is answered at once; a run with a proposed write waits for approval.
CREATE TABLE aura_agent_run (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id text NOT NULL REFERENCES "user",
  actor_role text NOT NULL,
  agent text NOT NULL CHECK (agent ~ '^aura\.[a-z]+\.[a-z0-9-]+$'),
  agent_version integer NOT NULL CHECK (agent_version > 0),
  registry_id text NOT NULL CHECK (registry_id ~ '^AG[A-Z]{2}-[0-9]{3}$'),
  mode text NOT NULL CHECK (mode IN ('deterministic','fixture_model')),
  input jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object'),
  preview jsonb NOT NULL CHECK (jsonb_typeof(preview) = 'object'),
  action text CHECK (action IS NULL OR action ~ '^[a-z_]+$'),
  state text NOT NULL CHECK (state IN ('answered','awaiting_approval','succeeded','cancelled')),
  outcome_kind text, outcome_ref text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '30 minutes',
  finished_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((state = 'succeeded') = (outcome_ref IS NOT NULL)),
  CHECK ((state = 'awaiting_approval') = (finished_at IS NULL)),
  CHECK (state <> 'awaiting_approval' OR action IS NOT NULL)
);
CREATE INDEX aura_agent_run_owner ON aura_agent_run (institution_id,actor_id,created_at DESC);
CREATE INDEX aura_agent_run_budget ON aura_agent_run (institution_id,created_at DESC);
CREATE TABLE aura_agent_tool_call (
  institution_id uuid NOT NULL, run_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 20),
  tool text NOT NULL CHECK (tool ~ '^[a-z_]+$'),
  records integer NOT NULL CHECK (records >= 0),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,run_id,sequence),
  FOREIGN KEY (institution_id,run_id) REFERENCES aura_agent_run
);
CREATE TABLE aura_agent_approval (
  institution_id uuid NOT NULL, run_id uuid NOT NULL,
  decided_by text NOT NULL REFERENCES "user",
  decision text NOT NULL CHECK (decision IN ('confirmed','cancelled')),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,run_id),
  FOREIGN KEY (institution_id,run_id) REFERENCES aura_agent_run
);
GRANT SELECT, INSERT ON aura_agent_run, aura_agent_tool_call, aura_agent_approval TO nexus_app;
GRANT UPDATE (state,outcome_kind,outcome_ref,finished_at) ON aura_agent_run TO nexus_app;
