-- SL-005: volunteering. The office publishes a service activity and names a current teacher as its coordinator, or a club's
-- lead, officer or faculty advisor publishes one for their active club and coordinates it. Current students log the hours
-- they served; the activity's coordinator verifies or declines each entry with a reason, never their own (the office verifies
-- a coordinator's own entries). Verified entries appear on the student's profile under its visibility.
CREATE TABLE service_activity (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  club_id uuid,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1500),
  location text NOT NULL CHECK (length(btrim(location)) BETWEEN 1 AND 200),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  coordinator_id text NOT NULL REFERENCES "user",
  coordinator_role text NOT NULL CHECK (coordinator_role IN ('faculty','student')),
  published_by text NOT NULL REFERENCES "user",
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed')),
  closed_by text REFERENCES "user",
  closed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,club_id) REFERENCES club,
  CHECK (ends_on >= starts_on AND ends_on - starts_on <= 366),
  CHECK (coordinator_role='faculty' OR club_id IS NOT NULL),
  CHECK ((state='closed') = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (closed_by IS NULL))
);
CREATE INDEX service_activity_open ON service_activity (institution_id,ends_on) WHERE state='open';
CREATE INDEX service_activity_coordinator ON service_activity (institution_id,coordinator_id);

CREATE TABLE service_contribution (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  served_on date NOT NULL,
  hours numeric(3,1) NOT NULL CHECK (hours BETWEEN 0.5 AND 12 AND hours*2 = trunc(hours*2)),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 500),
  logged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','verified','declined')),
  reviewed_by text REFERENCES "user",
  reviewed_at timestamptz,
  review_note text CHECK (review_note IS NULL OR length(btrim(review_note)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,activity_id) REFERENCES service_activity,
  CHECK ((state='submitted') = (reviewed_at IS NULL) AND (reviewed_at IS NULL) = (reviewed_by IS NULL)),
  CHECK (state<>'declined' OR review_note IS NOT NULL),
  CHECK (reviewed_by IS NULL OR reviewed_by<>student_id)
);
CREATE UNIQUE INDEX service_contribution_day ON service_contribution (institution_id,activity_id,student_id,served_on) WHERE state<>'declined';
CREATE INDEX service_contribution_student ON service_contribution (institution_id,student_id,state);
CREATE INDEX service_contribution_activity ON service_contribution (institution_id,activity_id,state);

GRANT SELECT, INSERT ON service_activity, service_contribution TO nexus_app;
GRANT UPDATE (state,closed_by,closed_at) ON service_activity TO nexus_app;
GRANT UPDATE (state,reviewed_by,reviewed_at,review_note) ON service_contribution TO nexus_app;
