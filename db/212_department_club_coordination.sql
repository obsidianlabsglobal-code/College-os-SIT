-- DH-020: the HOD of the department a club is linked to coordinates it within that link. They name a faculty
-- coordinator (a current teacher of the department), endorse or return an upcoming event with a reason (a department
-- record beside the club's own approvals, never a change to the event), and send a short note or request to the club's
-- leads. The coordinator belongs to the link: unlinking the club or moving it to another department clears it.
ALTER TABLE club_department
  ADD COLUMN coordinator_id text REFERENCES "user",
  ADD COLUMN coordinator_named_by text REFERENCES "user",
  ADD COLUMN coordinator_named_at timestamptz,
  ADD CONSTRAINT club_department_coordinator_named CHECK ((coordinator_id IS NULL) = (coordinator_named_at IS NULL)
    AND (coordinator_id IS NULL) = (coordinator_named_by IS NULL));
GRANT UPDATE (coordinator_id,coordinator_named_by,coordinator_named_at) ON club_department TO nexus_app;

-- Each decision is kept; the latest one for an event is the department's current position.
CREATE TABLE club_event_endorsement (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  department_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('endorsed','returned')),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  event_revision integer NOT NULL,
  decided_by text NOT NULL REFERENCES "user",
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,event_id) REFERENCES club_event,
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK (decision = 'endorsed' OR reason IS NOT NULL)
);
CREATE INDEX club_event_endorsement_event ON club_event_endorsement (institution_id,event_id,decided_at DESC);

CREATE TABLE club_department_note (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL,
  department_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  kind text NOT NULL CHECK (kind IN ('note','request')),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,club_id) REFERENCES club,
  FOREIGN KEY (institution_id,department_id) REFERENCES department
);
CREATE INDEX club_department_note_club ON club_department_note (institution_id,club_id,created_at DESC);

GRANT SELECT, INSERT ON club_event_endorsement, club_department_note TO nexus_app;
