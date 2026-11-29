-- CR-007, CR-009, CR-010: official terms that can be displayed or checked deterministically.
ALTER TABLE opportunity_listing ADD COLUMN team_min integer, ADD COLUMN team_max integer,
  ADD COLUMN funding_terms text CHECK (length(btrim(funding_terms)) BETWEEN 1 AND 400),
  ADD CONSTRAINT opportunity_team_terms CHECK (
    (team_min IS NULL AND team_max IS NULL) OR
    (kind='hackathon' AND team_min IS NOT NULL AND team_max IS NOT NULL AND team_min BETWEEN 1 AND 50 AND team_max BETWEEN team_min AND 50)),
  ADD CONSTRAINT opportunity_funding_terms CHECK (funding_terms IS NULL OR kind='fellowship');
ALTER TABLE opportunity_application ADD COLUMN declared_team_size integer CHECK (declared_team_size BETWEEN 1 AND 50);
GRANT UPDATE (declared_team_size) ON opportunity_application TO nexus_app;
