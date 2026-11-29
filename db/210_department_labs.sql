-- DH-018: the office records a room or piece of equipment as a laboratory of one department. The head of that department
-- sees its free and taken times and requests it for a course section over a date range or as a weekly slot. A request
-- is one lab allocation that becomes one ordinary facility booking per occurrence, so the office decides it in the same
-- booking queue (with the same clash checks) and the department sees each occurrence's state. decided_at records when
-- the office (or a supervising teacher) decided a booking, so the department can see how long requests waited.
ALTER TABLE campus_resource ADD COLUMN IF NOT EXISTS lab_department_id uuid;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campus_resource_lab_department') THEN
    ALTER TABLE campus_resource ADD CONSTRAINT campus_resource_lab_department
      FOREIGN KEY (institution_id,lab_department_id) REFERENCES department (institution_id,id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS campus_resource_lab ON campus_resource (institution_id,lab_department_id) WHERE lab_department_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS lab_allocation (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  requested_by text NOT NULL REFERENCES "user",
  repeat text NOT NULL CHECK (repeat IN ('once','daily','weekly')),
  first_on date NOT NULL,
  last_on date NOT NULL,
  starts time NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 15 AND 600),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  FOREIGN KEY (institution_id,resource_id) REFERENCES campus_resource,
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK (first_on <= last_on AND last_on - first_on <= 120),
  CHECK (repeat <> 'once' OR first_on = last_on)
);
CREATE INDEX IF NOT EXISTS lab_allocation_department ON lab_allocation (institution_id,department_id,created_at DESC);

ALTER TABLE facility_booking ADD COLUMN IF NOT EXISTS allocation_id uuid, ADD COLUMN IF NOT EXISTS decided_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'facility_booking_allocation') THEN
    ALTER TABLE facility_booking ADD CONSTRAINT facility_booking_allocation FOREIGN KEY (institution_id,allocation_id) REFERENCES lab_allocation (institution_id,id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS facility_booking_allocation ON facility_booking (institution_id,allocation_id) WHERE allocation_id IS NOT NULL;

GRANT SELECT, INSERT ON lab_allocation TO nexus_app;
GRANT UPDATE (decided_at) ON facility_booking TO nexus_app;
GRANT UPDATE (lab_department_id) ON campus_resource TO nexus_app;
