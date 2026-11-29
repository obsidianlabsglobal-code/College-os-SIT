-- AD-016: the principal may also lend scholarship decisions (AD-014) and purchase-request decisions (AD-015) under the same
-- delegation rules; decisions made under them are recorded with their own outcome words.
ALTER TABLE approval_rule DROP CONSTRAINT approval_rule_kind_check;
ALTER TABLE approval_rule ADD CONSTRAINT approval_rule_kind_check CHECK (kind IN ('policy','course_plan','scholarship','procurement'));
ALTER TABLE approval_rule DROP CONSTRAINT approval_rule_check;
ALTER TABLE approval_rule ADD CONSTRAINT approval_rule_granted_as_kind CHECK ((kind = 'course_plan') = (granted_as = 'hod'));
ALTER TABLE delegated_decision DROP CONSTRAINT delegated_decision_decision_check;
ALTER TABLE delegated_decision ADD CONSTRAINT delegated_decision_decision_check
  CHECK (decision IN ('approved','rejected','returned','awarded','declined','authorized'));
