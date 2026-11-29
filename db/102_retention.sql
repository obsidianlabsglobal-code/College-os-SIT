-- ID-010: the worker deletes short-lived personal data on a schedule (docs/PRIVACY_RETENTION.md). Only the worker role
-- gets these deletes; the web app's role does not.
GRANT SELECT, DELETE ON sign_in_failure, sign_in_code_request, dev_mailbox, search_recent TO nexus_worker;
GRANT DELETE ON push_message TO nexus_worker;
CREATE TABLE retention_run (
  id bigserial PRIMARY KEY,
  ran_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted jsonb NOT NULL
);
GRANT SELECT, INSERT ON retention_run TO nexus_worker;
GRANT USAGE ON SEQUENCE retention_run_id_seq TO nexus_worker;
GRANT SELECT ON retention_run TO nexus_app;
