-- FC-023: a teacher shares one of their own items (a research project they lead, course material they added, or a
-- question from their bank) with a named colleague in the same institution. A colleague who does not teach in the
-- item's department needs the approval of that department's head first. Collaborators read only the shared item, and
-- the owner can revoke the share at any time; readers check the share's state on every read.
CREATE TABLE collaboration_share (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES "user",
  collaborator_id text NOT NULL REFERENCES "user",
  department_id uuid NOT NULL,
  project_id uuid,
  resource_id uuid,
  question_id uuid,
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  approval_required boolean NOT NULL,
  state text NOT NULL CHECK (state IN ('awaiting_approval','active','declined','revoked')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  FOREIGN KEY (institution_id,project_id) REFERENCES research_project,
  FOREIGN KEY (institution_id,resource_id) REFERENCES course_resource,
  FOREIGN KEY (institution_id,question_id) REFERENCES bank_question,
  CHECK (num_nonnulls(project_id,resource_id,question_id) = 1),
  CHECK (owner_id <> collaborator_id),
  CHECK (decided_by IS NULL OR decided_by <> owner_id),
  CHECK (approval_required OR (decided_by IS NULL AND state <> 'awaiting_approval' AND state <> 'declined')),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL) AND (decided_by IS NULL) = (decision_reason IS NULL)),
  CHECK (state <> 'awaiting_approval' OR decided_by IS NULL),
  CHECK (state <> 'declined' OR decided_by IS NOT NULL),
  CHECK ((state = 'revoked') = (revoked_at IS NOT NULL))
);
-- One open share per item and collaborator: repeating a share returns the existing one.
CREATE UNIQUE INDEX collaboration_share_open ON collaboration_share
  (institution_id,collaborator_id,(coalesce(project_id,resource_id,question_id))) WHERE state IN ('awaiting_approval','active');
CREATE INDEX collaboration_share_owner ON collaboration_share (institution_id,owner_id,created_at DESC);
CREATE INDEX collaboration_share_collaborator ON collaboration_share (institution_id,collaborator_id) WHERE state = 'active';
CREATE INDEX collaboration_share_awaiting ON collaboration_share (institution_id,department_id) WHERE state = 'awaiting_approval';
GRANT SELECT, INSERT ON collaboration_share TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason,revoked_at) ON collaboration_share TO nexus_app;
