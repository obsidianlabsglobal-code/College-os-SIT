-- OP-015 / OP-006: the person who reported a repair confirms that it is fixed; a confirmed repair can no longer be reopened.
ALTER TABLE case_record ADD COLUMN confirmed_at timestamptz,
  ADD CONSTRAINT case_record_confirmed CHECK (confirmed_at IS NULL OR (kind = 'facility' AND state = 'resolved'));
GRANT UPDATE (confirmed_at) ON case_record TO nexus_app;

-- OP-011: the safety response window. The office proposes how many hours an unassigned report may wait; the principal
-- approves or declines. Without a row the window is 24 hours.
CREATE TABLE incident_response_policy (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  escalate_hours integer NOT NULL DEFAULT 24 CHECK (escalate_hours BETWEEN 1 AND 168),
  approved_by text REFERENCES "user",
  approved_at timestamptz,
  proposed_hours integer CHECK (proposed_hours BETWEEN 1 AND 168),
  proposed_reason text CHECK (proposed_reason IS NULL OR length(btrim(proposed_reason)) BETWEEN 1 AND 500),
  proposed_by text REFERENCES "user",
  revision integer NOT NULL DEFAULT 1,
  CHECK ((proposed_hours IS NULL) = (proposed_by IS NULL) AND (proposed_hours IS NULL) = (proposed_reason IS NULL)),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL))
);
GRANT SELECT, INSERT ON incident_response_policy TO nexus_app;
GRANT UPDATE (escalate_hours,approved_by,approved_at,proposed_hours,proposed_reason,proposed_by,revision) ON incident_response_policy TO nexus_app;
GRANT SELECT ON incident_response_policy TO nexus_worker;

-- OP-011: when a safety report is still unassigned at the end of the window, the office and the principal are told in the app.
INSERT INTO automation_rule (key,event_type,title,authority,workflow) VALUES
  ('safety-escalate','case.opened','Tell the office and the principal when a safety report has no owner after the response window','L3','cases');
