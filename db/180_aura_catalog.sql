-- AURA agent catalog runs (AGST, AGFT, AGHD and later catalog areas). One row per agent run by its owner.
-- A read run is answered at once. A run that prepared a draft waits for the owner's confirmation; confirming
-- claims the row ('confirming'), the agent's existing domain service writes the record, then the row records it.
CREATE TABLE aura_agent_run (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id text NOT NULL REFERENCES "user",
  actor_role text NOT NULL,
  agent text NOT NULL CHECK (agent ~ '^[A-Z]{2,6}-[0-9]{3}$'),
  agent_version integer NOT NULL CHECK (agent_version > 0),
  mode text NOT NULL CHECK (mode IN ('deterministic','model','model_unavailable')),
  state text NOT NULL CHECK (state IN ('answered','awaiting_confirmation','confirming','confirmed','cancelled')),
  input jsonb NOT NULL CHECK (jsonb_typeof(input)='object'),
  preview jsonb CHECK (preview IS NULL OR jsonb_typeof(preview)='object'),
  draft jsonb CHECK (draft IS NULL OR jsonb_typeof(draft)='object'),
  tool_calls integer NOT NULL DEFAULT 0 CHECK (tool_calls BETWEEN 0 AND 20),
  model_calls integer NOT NULL DEFAULT 0 CHECK (model_calls BETWEEN 0 AND 3),
  entity_id uuid,
  result_href text CHECK (result_href IS NULL OR result_href ~ '^/[^/\\]'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '30 minutes',
  decided_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((draft IS NOT NULL) OR state IN ('answered')),
  CHECK ((state='confirmed') = (entity_id IS NOT NULL)),
  CHECK ((state IN ('confirmed','cancelled')) = (decided_at IS NOT NULL))
);
CREATE INDEX aura_agent_run_owner ON aura_agent_run (institution_id,actor_id,created_at DESC);
CREATE INDEX aura_agent_run_admission ON aura_agent_run (institution_id,created_at DESC);

CREATE TABLE aura_agent_tool_call (
  institution_id uuid NOT NULL,
  run_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 20),
  tool text NOT NULL CHECK (tool ~ '^[a-z_]{3,60}$'),
  records integer NOT NULL CHECK (records >= 0),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,run_id,sequence),
  FOREIGN KEY (institution_id,run_id) REFERENCES aura_agent_run
);

GRANT SELECT, INSERT ON aura_agent_run, aura_agent_tool_call TO nexus_app;
GRANT UPDATE (state,preview,entity_id,result_href,decided_at) ON aura_agent_run TO nexus_app;
