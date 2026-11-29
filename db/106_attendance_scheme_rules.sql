-- SA-007: a scheme-specific minimum inside an attendance policy version. Drafted with the version, so the
-- principal approves the version and its scheme rules together; a version without a rule for a scheme uses its general minimum.
CREATE TABLE policy_scheme_threshold (
  institution_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  version integer NOT NULL,
  scheme_id uuid NOT NULL,
  threshold integer NOT NULL CHECK (threshold BETWEEN 1 AND 100),
  PRIMARY KEY (institution_id,policy_id,version,scheme_id),
  FOREIGN KEY (institution_id,policy_id,version) REFERENCES policy_version ON DELETE CASCADE, -- cleanup only; nexus_app cannot delete
  FOREIGN KEY (institution_id,scheme_id) REFERENCES academic_scheme
);
GRANT SELECT, INSERT ON policy_scheme_threshold TO nexus_app;
