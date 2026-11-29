-- SA-015: continuous internal evaluation (CIE) components per course offering. A current teacher of the offering proposes the
-- full set (name, kind, maximum marks, weight, optionally the published internal sitting it is held in); weights total 100.
-- The head of the course's department approves or returns it with a reason. Approved sets are fixed: a change is a new version
-- that replaces the approved one when it is approved. Students on the course see only the approved set.
CREATE TABLE cie_plan (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','returned','replaced')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  proposed_by text NOT NULL REFERENCES "user",
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,offering_id,version),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK ((state = 'proposed') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (state <> 'returned' OR reason IS NOT NULL)
);
-- At most one proposal waiting and one approved set per offering.
CREATE UNIQUE INDEX cie_plan_one_proposed ON cie_plan (institution_id,offering_id) WHERE state = 'proposed';
CREATE UNIQUE INDEX cie_plan_one_approved ON cie_plan (institution_id,offering_id) WHERE state = 'approved';

CREATE TABLE cie_component (
  institution_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 10),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('written_test','quiz','assignment','lab','project')),
  max_marks smallint NOT NULL CHECK (max_marks BETWEEN 1 AND 200),
  weight smallint NOT NULL CHECK (weight BETWEEN 1 AND 100),
  sitting_id uuid,
  PRIMARY KEY (institution_id,plan_id,position),
  UNIQUE (institution_id,plan_id,name),
  FOREIGN KEY (institution_id,plan_id) REFERENCES cie_plan,
  FOREIGN KEY (institution_id,sitting_id) REFERENCES exam_sitting
);
CREATE INDEX cie_component_sitting ON cie_component (institution_id,sitting_id) WHERE sitting_id IS NOT NULL;

GRANT SELECT, INSERT ON cie_plan, cie_component TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,reason) ON cie_plan TO nexus_app;
