-- AI-019: each AURA request records the tool versions available to the caller when it was created, and each model
-- call records the system prompt version it used (the model is already recorded per call). Old rows stay NULL.
ALTER TABLE aura_request ADD COLUMN pins jsonb CHECK (pins IS NULL OR jsonb_typeof(pins)='object');
ALTER TABLE aura_model_call ADD COLUMN prompt_version integer CHECK (prompt_version > 0);
