-- LE-010 / LE-011: dated milestones inside an improvement action. The action's creator or owner sets them while it is open;
-- only the owner marks one done. Measures count milestones met on or before their date.
CREATE TABLE improvement_milestone (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  action_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  due_on date NOT NULL,
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  done_at timestamptz,
  done_by text REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,action_id) REFERENCES improvement_action,
  CHECK ((done_at IS NULL) = (done_by IS NULL))
);
CREATE INDEX improvement_milestone_action ON improvement_milestone (institution_id,action_id,due_on);
GRANT SELECT, INSERT ON improvement_milestone TO nexus_app;
GRANT UPDATE (done_at,done_by) ON improvement_milestone TO nexus_app;
