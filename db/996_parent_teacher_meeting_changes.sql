-- Parent–teacher meetings (db/988) can be changed or cancelled before they start, by the people who can schedule them.
-- changed_at marks a moved or edited meeting so students see "Time changed"; a cancelled meeting keeps its row with a reason.
ALTER TABLE parent_teacher_meeting
  ADD COLUMN changed_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by text REFERENCES "user",
  ADD COLUMN cancel_reason text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 1 AND 500),
  ADD CONSTRAINT parent_teacher_meeting_cancelled CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL) AND (cancelled_at IS NULL) = (cancel_reason IS NULL));
GRANT UPDATE (starts_at,place,agenda,changed_at,cancelled_at,cancelled_by,cancel_reason) ON parent_teacher_meeting TO nexus_app;
