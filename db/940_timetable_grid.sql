-- Weekly timetable grid: the office and the HOD of a section's department fill a Mon–Sat × period grid per section.
-- One period plan per college (edited by the office or any HOD); class rows stay in class_session.
CREATE TABLE timetable_period_plan (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  periods jsonb NOT NULL CHECK (jsonb_typeof(periods) = 'array' AND jsonb_array_length(periods) BETWEEN 1 AND 16),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text NOT NULL REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT ON timetable_period_plan TO nexus_app;
GRANT UPDATE (periods, revision, updated_by, updated_at) ON timetable_period_plan TO nexus_app;

-- Editing a published grid slot changes its future occurrences in place (revision + change_reason, as room changes do);
-- past and recorded occurrences keep their original subject, teacher and room.
GRANT UPDATE (offering_id, faculty_id, batch_id, batch_number) ON class_session TO nexus_app;

-- A grid slot that was never published can be removed outright. Anything students could see is cancelled instead.
-- The guard applies to the app role only, so owner-run maintenance and test cleanup keep working.
CREATE FUNCTION class_session_delete_draft_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'draft' AND current_user = 'nexus_app' THEN
    RAISE EXCEPTION 'Only draft classes can be deleted' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER class_session_delete_draft_only BEFORE DELETE ON class_session
  FOR EACH ROW EXECUTE FUNCTION class_session_delete_draft_only();
GRANT DELETE ON class_session TO nexus_app;
