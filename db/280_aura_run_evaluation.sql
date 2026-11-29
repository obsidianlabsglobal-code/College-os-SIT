-- AI-015 Agent evaluation. The catalog runtime now records, per run, how much text went to and came from the
-- model (word counts only, no prices), why a model answer was refused, and runs that stopped because a tool
-- failed or the agent broke its limits ('failed': no preview, no draft, nothing saved). Safe to run twice.
ALTER TABLE aura_agent_run ADD COLUMN IF NOT EXISTS model_input_words integer NOT NULL DEFAULT 0 CHECK (model_input_words >= 0);
ALTER TABLE aura_agent_run ADD COLUMN IF NOT EXISTS model_output_words integer NOT NULL DEFAULT 0 CHECK (model_output_words >= 0);
ALTER TABLE aura_agent_run ADD COLUMN IF NOT EXISTS failure text CHECK (failure IS NULL OR failure IN (
  'tool_failed','tool_limit','undeclared_tool','agent_failed',
  'model_error','model_malformed','model_uncited','model_unknown_citation','model_oversized','model_over_budget'));
ALTER TABLE aura_agent_tool_call ADD COLUMN IF NOT EXISTS failed boolean NOT NULL DEFAULT false;

DO $$
DECLARE name text;
BEGIN
  -- Widen the state list to include 'failed'.
  FOR name IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid='aura_agent_run'::regclass AND c.contype='c'
      AND pg_get_constraintdef(c.oid) LIKE '%state%awaiting_confirmation%' AND c.conname <> 'aura_agent_run_state_known' LOOP
    EXECUTE format('ALTER TABLE aura_agent_run DROP CONSTRAINT %I', name);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='aura_agent_run'::regclass AND conname='aura_agent_run_state_known') THEN
    ALTER TABLE aura_agent_run ADD CONSTRAINT aura_agent_run_state_known
      CHECK (state IN ('answered','awaiting_confirmation','confirming','confirmed','cancelled','failed'));
  END IF;
  -- A run without a draft is either answered or failed; a failed run keeps no preview and names its failure.
  FOR name IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid='aura_agent_run'::regclass AND c.contype='c'
      AND pg_get_constraintdef(c.oid) LIKE '%draft IS NOT NULL%' AND c.conname <> 'aura_agent_run_draft_state' LOOP
    EXECUTE format('ALTER TABLE aura_agent_run DROP CONSTRAINT %I', name);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='aura_agent_run'::regclass AND conname='aura_agent_run_draft_state') THEN
    ALTER TABLE aura_agent_run ADD CONSTRAINT aura_agent_run_draft_state CHECK ((draft IS NOT NULL) OR state IN ('answered','failed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='aura_agent_run'::regclass AND conname='aura_agent_run_failed_shape') THEN
    ALTER TABLE aura_agent_run ADD CONSTRAINT aura_agent_run_failed_shape
      CHECK (state <> 'failed' OR (preview IS NULL AND draft IS NULL AND failure IN ('tool_failed','tool_limit','undeclared_tool','agent_failed')));
  END IF;
END $$;
