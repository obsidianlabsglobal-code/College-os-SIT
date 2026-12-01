-- AI-010 / Gemini adapter: a metadata-only log of every request the Gemini port is asked to make, written before anything
-- leaves NEXUS. It enforces the deployment's per-minute and per-day request caps (GEMINI_RPM, GEMINI_RPD) across every
-- server process, keeps Google's response id for reconciliation, and counts what the personal data guard removed or
-- refused. No prompt, answer, name or record text is stored here.
CREATE TABLE ai_provider_call (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('gemini')),
  model text NOT NULL CHECK (model ~ '^[a-z0-9.-]{3,80}$'),
  -- sent: claimed a slot and handed to the transport; refused_*: never sent.
  outcome text NOT NULL CHECK (outcome IN ('sent','succeeded','failed','indeterminate','refused_rate','refused_personal')),
  redacted boolean NOT NULL DEFAULT false,
  removed_count integer NOT NULL DEFAULT 0 CHECK (removed_count BETWEEN 0 AND 100000),
  provider_request_id text CHECK (provider_request_id IS NULL OR provider_request_id ~ '^[A-Za-z0-9_.:-]{3,120}$'),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((outcome='sent') = (finished_at IS NULL))
);
-- The caps count sent requests of one provider across colleges, newest first.
CREATE INDEX ai_provider_call_window ON ai_provider_call (provider,created_at DESC) WHERE outcome NOT IN ('refused_rate','refused_personal');
CREATE INDEX ai_provider_call_college ON ai_provider_call (institution_id,created_at DESC);
GRANT SELECT, INSERT ON ai_provider_call TO nexus_app;
GRANT UPDATE (outcome,provider_request_id,input_tokens,output_tokens,finished_at) ON ai_provider_call TO nexus_app;
