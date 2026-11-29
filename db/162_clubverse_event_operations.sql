INSERT INTO club_template (id,category_id,label) VALUES ('volunteering-organization','service','Volunteering organization');
ALTER TABLE club_event DROP CONSTRAINT club_event_activity_kind_check;
ALTER TABLE club_event ADD CONSTRAINT club_event_activity_kind_check
  CHECK (activity_kind IN ('general','performance','production','sports','service'));

CREATE TABLE club_volunteer_shift (
  institution_id uuid NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  volunteer_id text NOT NULL REFERENCES "user",
  duty text NOT NULL CHECK (char_length(btrim(duty)) BETWEEN 1 AND 160),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  assigned_by text NOT NULL REFERENCES "user",
  cancelled_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,event_id) REFERENCES club_event,
  CHECK (ends_at > starts_at)
);
CREATE INDEX club_volunteer_shift_event ON club_volunteer_shift (institution_id,event_id,starts_at);

CREATE TABLE club_event_outcome (
  institution_id uuid NOT NULL,
  event_id uuid NOT NULL,
  published_by text NOT NULL REFERENCES "user",
  published_at timestamptz NOT NULL DEFAULT now(),
  summary text NOT NULL CHECK (char_length(btrim(summary)) BETWEEN 1 AND 2000),
  registered integer NOT NULL CHECK (registered>=0),
  verified integer NOT NULL CHECK (verified BETWEEN 0 AND registered),
  feedback_count integer NOT NULL CHECK (feedback_count BETWEEN 0 AND registered),
  feedback_average numeric(3,2) CHECK (feedback_average BETWEEN 1 AND 5),
  PRIMARY KEY (institution_id,event_id),
  FOREIGN KEY (institution_id,event_id) REFERENCES club_event,
  CHECK (feedback_count>=5 OR feedback_average IS NULL)
);

CREATE TABLE club_event_material (
  institution_id uuid NOT NULL,
  event_id uuid NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  created_by text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  running_order text NOT NULL CHECK (char_length(btrim(running_order)) BETWEEN 1 AND 2000),
  promotion text NOT NULL CHECK (char_length(btrim(promotion)) BETWEEN 1 AND 1200),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by text REFERENCES "user",
  reviewed_at timestamptz,
  decision text CHECK (decision IN ('approved','declined')),
  decision_note text,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,event_id) REFERENCES club_event,
  CHECK ((reviewed_by IS NULL AND reviewed_at IS NULL AND decision IS NULL)
      OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND decision IS NOT NULL AND reviewed_by<>created_by))
);
CREATE UNIQUE INDEX club_event_material_one_pending ON club_event_material (institution_id,event_id) WHERE decision IS NULL;
CREATE INDEX club_event_material_event ON club_event_material (institution_id,event_id,reviewed_at DESC);

GRANT SELECT,INSERT ON club_volunteer_shift,club_event_outcome,club_event_material TO nexus_app;
GRANT UPDATE (cancelled_at) ON club_volunteer_shift TO nexus_app;
GRANT UPDATE (reviewed_at,reviewed_by,decision,decision_note) ON club_event_material TO nexus_app;
