-- AGFT-007: a teacher proposes changes to their own commitments. Nothing changes until whoever owns the commitment decides,
-- except a meeting the teacher organizes, which the teacher moves themselves after confirming.

-- A class-change request may ask for another room (one the college approved as an alternative for the class's room), a
-- new time on one day, or both. Approval moves the room through the office's own room-change check (free, enough seats).
ALTER TABLE class_change_request ALTER COLUMN starts_local DROP NOT NULL, ALTER COLUMN ends_local DROP NOT NULL,
  ADD COLUMN room_id uuid,
  ADD CONSTRAINT class_change_request_room FOREIGN KEY (institution_id,room_id) REFERENCES campus_resource,
  ADD CONSTRAINT class_change_request_what CHECK ((starts_local IS NULL) = (ends_local IS NULL) AND (starts_local IS NOT NULL OR room_id IS NOT NULL));

-- Meetings record their length, so clash checks stop assuming one hour. Existing meetings keep the hour that was assumed.
ALTER TABLE meeting ADD COLUMN duration_minutes integer NOT NULL DEFAULT 60 CHECK (duration_minutes BETWEEN 15 AND 480);
GRANT UPDATE (starts_at,duration_minutes) ON meeting TO nexus_app;

-- An invigilator asks the exam cell to swap a published duty with another teacher or to move the sitting. Nothing changes
-- until the exam cell approves; approval runs the sitting's clash checks in the same transaction.
CREATE TABLE exam_duty_request (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  sitting_id uuid NOT NULL,
  sitting_revision integer NOT NULL CHECK (sitting_revision >= 1),
  requested_by text NOT NULL REFERENCES "user",
  kind text NOT NULL CHECK (kind IN ('swap','reschedule')),
  swap_with text REFERENCES "user",
  starts_local timestamp,
  ends_local timestamp,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,sitting_id) REFERENCES exam_sitting,
  CHECK (kind <> 'swap' OR (swap_with IS NOT NULL AND swap_with <> requested_by AND starts_local IS NULL AND ends_local IS NULL)),
  CHECK (kind <> 'reschedule' OR (swap_with IS NULL AND starts_local IS NOT NULL AND ends_local > starts_local)),
  CHECK ((state = 'pending') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (state <> 'rejected' OR decision_reason IS NOT NULL)
);
CREATE UNIQUE INDEX exam_duty_request_open ON exam_duty_request (institution_id,sitting_id) WHERE state = 'pending';
CREATE INDEX exam_duty_request_teacher ON exam_duty_request (institution_id,requested_by,created_at DESC);
GRANT SELECT, INSERT ON exam_duty_request TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason) ON exam_duty_request TO nexus_app;
GRANT UPDATE (slot) ON exam_sitting TO nexus_app;

-- Participants are told in their inbox when the organizer moves a meeting (same outbox as other notices; mutable, SL-010).
INSERT INTO automation_rule (key,event_type,title,authority,workflow) VALUES
  ('meeting-moved-notify','meeting.moved','Tell a meeting''s participants that the organizer moved it','L3','timetable');
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_kinds_check,
  ADD CONSTRAINT account_preference_muted_kinds_check CHECK (muted_kinds <@ ARRAY['assignment','reminder','result','class','correction','case','attendance','request','followup','escalation','sport','partnership','meeting']);
GRANT SELECT ON meeting, meeting_participant TO nexus_worker;
