-- FC-025: teachers plan development activities ahead (a course, workshop or certification), then record them as done
-- through the existing development record, which the HOD verifies. The HOD sees the department's plans.
CREATE TABLE development_plan (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  faculty_id text NOT NULL REFERENCES "user",
  department_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  target_on date NOT NULL,
  hours numeric(5,1) NOT NULL CHECK (hours > 0 AND hours <= 500),
  record_id uuid,
  dropped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  FOREIGN KEY (institution_id,record_id) REFERENCES development_record,
  CHECK (record_id IS NULL OR dropped_at IS NULL)
);
GRANT SELECT, INSERT ON development_plan TO nexus_app;
GRANT UPDATE (record_id,dropped_at) ON development_plan TO nexus_app;
