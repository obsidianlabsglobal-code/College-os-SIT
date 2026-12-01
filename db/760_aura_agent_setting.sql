-- PL-016: governed per-college settings for predefined AURA catalog agents. The office switches a catalog agent off or
-- on for its own college, with a reason, and may lower that agent's daily run limit below the catalog default. Only the
-- switch and the limit are stored: no code, prompt, tool or reader can be configured here. A college with no row uses
-- the catalog as reviewed in code (on, no daily limit beyond the hourly limits).
CREATE TABLE aura_agent_setting (
  institution_id uuid NOT NULL REFERENCES institution,
  agent text NOT NULL CHECK (agent ~ '^[A-Z]{2,6}-[0-9]{3}$'),
  enabled boolean NOT NULL DEFAULT true,
  -- At most the catalog's college-wide hourly limit times 24; the service also refuses anything above that.
  daily_limit integer CHECK (daily_limit IS NULL OR daily_limit BETWEEN 1 AND 48000),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  changed_by text NOT NULL REFERENCES "user"(id),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,agent)
);
GRANT SELECT, INSERT ON aura_agent_setting TO nexus_app;
GRANT UPDATE (enabled,daily_limit,reason,changed_by,changed_at) ON aura_agent_setting TO nexus_app;

-- Every change, kept for the office's record. The audit event names only this row; the reason stays here.
CREATE TABLE aura_agent_setting_change (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  agent text NOT NULL CHECK (agent ~ '^[A-Z]{2,6}-[0-9]{3}$'),
  enabled boolean NOT NULL,
  daily_limit integer CHECK (daily_limit IS NULL OR daily_limit BETWEEN 1 AND 48000),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  changed_by text NOT NULL REFERENCES "user"(id),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX aura_agent_setting_change_agent ON aura_agent_setting_change (institution_id,agent,changed_at DESC);
GRANT SELECT, INSERT ON aura_agent_setting_change TO nexus_app;

-- The daily limit counts one agent's runs in one college since local midnight.
CREATE INDEX aura_agent_run_agent_day ON aura_agent_run (institution_id,agent,created_at DESC);
