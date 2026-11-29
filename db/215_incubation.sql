-- CR-023 Incubation: founders submit a shared idea to the incubation cell (office or principal), reviewers decide with
-- reasons, accepted ventures get milestones with due dates and evidence. Every transition is a row in incubation_event.
CREATE TABLE incubation_application (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  idea_id uuid NOT NULL,
  submitted_by text NOT NULL REFERENCES "user",
  pitch text NOT NULL CHECK (length(btrim(pitch)) BETWEEN 1 AND 2000),
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','under_review','accepted','declined','returned','withdrawn')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 1000),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,idea_id) REFERENCES startup_idea,
  CHECK (state NOT IN ('accepted','declined','returned') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL AND decision_reason IS NOT NULL))
);
CREATE UNIQUE INDEX incubation_application_active ON incubation_application (institution_id,idea_id)
  WHERE state IN ('submitted','under_review','accepted');

CREATE TABLE incubation_event (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('submitted','under_review','accepted','declined','returned','withdrawn')),
  actor_id text NOT NULL REFERENCES "user",
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 1000),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,application_id) REFERENCES incubation_application
);
CREATE INDEX incubation_event_application ON incubation_event (institution_id,application_id,occurred_at);

CREATE TABLE incubation_milestone (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  due_on date NOT NULL,
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','submitted','met')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  evidence text CHECK (evidence IS NULL OR length(btrim(evidence)) BETWEEN 1 AND 1000),
  evidence_by text REFERENCES "user",
  evidence_at timestamptz,
  review_note text CHECK (review_note IS NULL OR length(btrim(review_note)) BETWEEN 1 AND 500),
  reviewed_by text REFERENCES "user",
  reviewed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,application_id) REFERENCES incubation_application,
  CHECK (state = 'open' OR (evidence IS NOT NULL AND evidence_by IS NOT NULL AND evidence_at IS NOT NULL)),
  CHECK (state <> 'met' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_note IS NOT NULL))
);
CREATE INDEX incubation_milestone_application ON incubation_milestone (institution_id,application_id,due_on);

GRANT SELECT, INSERT ON incubation_application, incubation_event, incubation_milestone TO nexus_app;
GRANT UPDATE (state,revision,decided_by,decided_at,decision_reason) ON incubation_application TO nexus_app;
GRANT UPDATE (state,revision,evidence,evidence_by,evidence_at,review_note,reviewed_by,reviewed_at) ON incubation_milestone TO nexus_app;
