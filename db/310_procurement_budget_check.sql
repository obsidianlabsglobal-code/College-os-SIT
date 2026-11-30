-- AD-015: the budget check recorded with the principal's authorization. "within" means the chosen proposal fitted the
-- remaining balance of a head of the approved budget for that financial year (the department's or a college-wide head,
-- less purchases already authorized for the department but not yet charged); "no_budget" means no budget was approved
-- for that year, so the authorization was recorded as outside a budget. Older authorizations have no check.
ALTER TABLE procurement_request
  ADD COLUMN budget_check text CHECK (budget_check IN ('within','no_budget')),
  ADD COLUMN budget_available_paise bigint,
  ADD CONSTRAINT procurement_budget_check_shape CHECK ((budget_check IS NOT DISTINCT FROM 'within') = (budget_available_paise IS NOT NULL));
GRANT UPDATE (budget_check,budget_available_paise) ON procurement_request TO nexus_app;
