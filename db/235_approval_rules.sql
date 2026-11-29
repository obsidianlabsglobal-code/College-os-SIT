-- AD-016: general delegation rules. The principal lends policy decisions, or a department head lends their department's
-- course-plan decisions, to a named person for a period. Each decision made under a rule records the rule; expiry,
-- revocation or the approver leaving their role stops it.
CREATE TABLE approval_rule (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('policy','course_plan')),
  granted_by text NOT NULL REFERENCES "user",
  granted_as text NOT NULL CHECK (granted_as IN ('principal','hod')),
  department_id uuid,
  delegate_id text NOT NULL REFERENCES "user",
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  starts_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by text REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK ((kind = 'policy') = (granted_as = 'principal')),
  CHECK ((kind = 'course_plan') = (department_id IS NOT NULL)),
  CHECK (delegate_id <> granted_by),
  CHECK (expires_at > starts_at),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX approval_rule_live ON approval_rule (institution_id,delegate_id,kind) WHERE revoked_at IS NULL;
GRANT SELECT, INSERT ON approval_rule TO nexus_app;
GRANT UPDATE (revoked_at,revoked_by) ON approval_rule TO nexus_app;

CREATE TABLE delegated_decision (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  rule_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 0),
  decision text NOT NULL CHECK (decision IN ('approved','rejected','returned')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  decided_by text NOT NULL REFERENCES "user",
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,rule_id) REFERENCES approval_rule
);
CREATE INDEX delegated_decision_rule ON delegated_decision (institution_id,rule_id);
GRANT SELECT, INSERT ON delegated_decision TO nexus_app;
