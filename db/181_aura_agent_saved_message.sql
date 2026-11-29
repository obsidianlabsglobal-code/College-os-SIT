-- The plain confirmation an agent's save step returned (e.g. "Request sent to the office."), shown with the saved run.
ALTER TABLE aura_agent_run ADD COLUMN result_message text CHECK (result_message IS NULL OR length(result_message) BETWEEN 1 AND 300);
GRANT UPDATE (result_message) ON aura_agent_run TO nexus_app;
