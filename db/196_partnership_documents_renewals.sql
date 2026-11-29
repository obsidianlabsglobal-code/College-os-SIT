-- LE-013: the signed agreement document and renewal reminders. The office uploads the agreement as a private PDF (each
-- upload is a new version; nothing is overwritten) and sets how many days before the end of an approved agreement the
-- office and the principal are reminded. The reminder is an automation job queued when the agreement is approved; the
-- worker re-reads the agreement and the notice period every run, defers until the reminder date, and alerts each current
-- office member and principal once in the app.
ALTER TABLE partnership_agreement ADD COLUMN remind_days integer NOT NULL DEFAULT 30 CHECK (remind_days BETWEEN 1 AND 365);
GRANT UPDATE (remind_days) ON partnership_agreement TO nexus_app;

CREATE TABLE partnership_document (
  institution_id uuid NOT NULL,
  agreement_id uuid NOT NULL,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000),
  filename text NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 150),
  mime text NOT NULL CHECK (mime = 'application/pdf'),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 4194304),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  uploaded_by text NOT NULL REFERENCES "user",
  uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,agreement_id,version),
  FOREIGN KEY (institution_id,agreement_id) REFERENCES partnership_agreement
);
GRANT SELECT, INSERT ON partnership_document TO nexus_app;

-- Automation: a new workflow group and inbox kind for agreements.
ALTER TABLE automation_rule DROP CONSTRAINT automation_rule_workflow_check,
  ADD CONSTRAINT automation_rule_workflow_check CHECK (workflow IN ('attendance','assignments','results','requests','timetable','cases','sports','partnerships'));
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_kinds_check,
  ADD CONSTRAINT account_preference_muted_kinds_check CHECK (muted_kinds <@ ARRAY['assignment','reminder','result','class','correction','case','attendance','request','followup','escalation','sport','partnership']);
INSERT INTO automation_rule (key,event_type,title,authority,workflow) VALUES
  ('partnership-renewal-remind','partnership.approved','Remind the office and the principal before an approved agreement ends','L3','partnerships');
-- Agreements approved before this rule existed get their reminder job too.
INSERT INTO job (institution_id,event_id,rule_key,handler_version)
  SELECT e.institution_id,e.id,'partnership-renewal-remind',1 FROM audit_event e WHERE e.action='partnership.approved'
  ON CONFLICT DO NOTHING;
-- The worker reads the agreement term and notice period; it never reads the document.
GRANT SELECT ON partnership_agreement TO nexus_worker;
