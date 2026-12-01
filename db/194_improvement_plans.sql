-- LE-011: approved improvement plans. The office (institution-wide or for a department) or a department head (for their
-- department) drafts a plan with a period and numbered goals, each with a measurable target, and sends it to the principal.
-- The drafter may revise it while it waits or after it is returned; each revision keeps its own goals. The principal
-- approves the exact revision they read or returns it with a reason. Improvement actions link to a goal of an approved
-- plan, and the plan is measured through those actions and their milestones.
CREATE TABLE improvement_plan (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 1000),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','approved','returned')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 1000),
  drafted_by text NOT NULL REFERENCES "user",
  drafted_role text NOT NULL CHECK (drafted_role IN ('admin','hod')),
  drafted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  submitted_by text NOT NULL REFERENCES "user",
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK (starts_on <= ends_on),
  CHECK (drafted_role = 'admin' OR department_id IS NOT NULL),
  CHECK ((state = 'submitted') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (state <> 'returned' OR decision_reason IS NOT NULL),
  CHECK (decided_by IS NULL OR decided_by <> submitted_by)
);
CREATE INDEX improvement_plan_state ON improvement_plan (institution_id,state,ends_on);

CREATE TABLE improvement_plan_goal (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 1000),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 8),
  goal text NOT NULL CHECK (length(btrim(goal)) BETWEEN 1 AND 300),
  target text NOT NULL CHECK (length(btrim(target)) BETWEEN 1 AND 300),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,plan_id,id),
  UNIQUE (institution_id,plan_id,revision,position),
  FOREIGN KEY (institution_id,plan_id) REFERENCES improvement_plan
);

ALTER TABLE improvement_action ADD COLUMN plan_id uuid, ADD COLUMN goal_id uuid,
  ADD FOREIGN KEY (institution_id,plan_id) REFERENCES improvement_plan,
  ADD FOREIGN KEY (institution_id,plan_id,goal_id) REFERENCES improvement_plan_goal (institution_id,plan_id,id),
  ADD CHECK ((plan_id IS NULL) = (goal_id IS NULL));
CREATE INDEX improvement_action_plan ON improvement_action (institution_id,plan_id) WHERE plan_id IS NOT NULL;

GRANT SELECT, INSERT ON improvement_plan, improvement_plan_goal TO nexus_app;
GRANT UPDATE (title,purpose,starts_on,ends_on,state,revision,submitted_by,submitted_at,decided_by,decided_at,decision_reason) ON improvement_plan TO nexus_app;
-- An open action's creator links it to a goal of an approved plan once; the link is not changed afterwards.
GRANT UPDATE (plan_id,goal_id) ON improvement_action TO nexus_app;
