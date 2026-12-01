-- ID-013: staff training and support. The office records a training session (topic, date, who ran it) and the members it
-- was for, then marks each invited member attended or missed. A staff member asks for help from their own account and the
-- office answers with a short reply.
CREATE TABLE training_session (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  topic text NOT NULL CHECK (length(btrim(topic)) BETWEEN 1 AND 160),
  held_on date NOT NULL,
  run_by text NOT NULL CHECK (length(btrim(run_by)) BETWEEN 1 AND 120),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE TABLE training_invitation (
  institution_id uuid NOT NULL,
  session_id uuid NOT NULL,
  member_id text NOT NULL REFERENCES "user",
  attendance text CHECK (attendance IN ('attended','missed')),
  marked_by text REFERENCES "user",
  marked_at timestamptz,
  PRIMARY KEY (institution_id,session_id,member_id),
  FOREIGN KEY (institution_id,session_id) REFERENCES training_session,
  CHECK ((attendance IS NULL) = (marked_by IS NULL) AND (attendance IS NULL) = (marked_at IS NULL))
);
CREATE INDEX training_invitation_member ON training_invitation (institution_id,member_id);
CREATE TABLE staff_support_request (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  requester_id text NOT NULL REFERENCES "user",
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  answer text CHECK (length(btrim(answer)) BETWEEN 1 AND 300),
  answered_by text REFERENCES "user",
  answered_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((answer IS NULL) = (answered_by IS NULL) AND (answer IS NULL) = (answered_at IS NULL))
);
CREATE INDEX staff_support_request_requester ON staff_support_request (institution_id,requester_id,created_at DESC);
GRANT SELECT, INSERT ON training_session, training_invitation, staff_support_request TO nexus_app;
GRANT UPDATE (attendance,marked_by,marked_at) ON training_invitation TO nexus_app;
GRANT UPDATE (answer,answered_by,answered_at) ON staff_support_request TO nexus_app;
