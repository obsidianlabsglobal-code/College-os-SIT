-- LE-003: the academic indicators the principal tracks by cohort (term and section). The office proposes a versioned set — which
-- indicators from the computed catalogue, each with its definition (frozen with the version) and a target — and the principal
-- approves or returns it with a reason. An approved set replaces the previous one; earlier versions stay as history.
CREATE TABLE cohort_indicator_set (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  version integer NOT NULL CHECK (version > 0),
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','returned','replaced')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  proposed_by text NOT NULL REFERENCES "user",
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,version),
  CHECK ((state = 'proposed') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK ((decided_by IS NULL) = (reason IS NULL))
);
CREATE UNIQUE INDEX cohort_indicator_set_one_proposed ON cohort_indicator_set (institution_id) WHERE state = 'proposed';
CREATE UNIQUE INDEX cohort_indicator_set_one_approved ON cohort_indicator_set (institution_id) WHERE state = 'approved';

CREATE TABLE cohort_indicator (
  institution_id uuid NOT NULL,
  set_id uuid NOT NULL,
  indicator text NOT NULL CHECK (indicator IN ('results_published','average_score','attendance','below_line')),
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 10),
  definition text NOT NULL CHECK (length(btrim(definition)) BETWEEN 1 AND 400),
  direction text NOT NULL CHECK (direction IN ('at_least','at_most')),
  target numeric(4,1) NOT NULL CHECK (target BETWEEN 0 AND 100),
  PRIMARY KEY (institution_id,set_id,indicator),
  UNIQUE (institution_id,set_id,position),
  FOREIGN KEY (institution_id,set_id) REFERENCES cohort_indicator_set
);

GRANT SELECT, INSERT ON cohort_indicator_set, cohort_indicator TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,reason) ON cohort_indicator_set TO nexus_app;
