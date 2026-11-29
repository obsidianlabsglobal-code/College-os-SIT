-- CR-020: the office explicitly configures the department and induction requirement for a room.
CREATE TABLE lab_induction_policy (
  institution_id uuid NOT NULL,
  room_id uuid NOT NULL,
  department_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (institution_id,room_id),
  UNIQUE (institution_id,room_id,department_id),
  FOREIGN KEY (institution_id,room_id) REFERENCES campus_resource,
  FOREIGN KEY (institution_id,department_id) REFERENCES department
);
CREATE TABLE lab_induction (
  institution_id uuid NOT NULL,
  room_id uuid NOT NULL,
  department_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  valid_through date NOT NULL,
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (institution_id,room_id,student_id),
  FOREIGN KEY (institution_id,room_id,department_id) REFERENCES lab_induction_policy (institution_id,room_id,department_id)
);
CREATE INDEX lab_induction_student ON lab_induction (institution_id,student_id,room_id);
GRANT SELECT, INSERT ON lab_induction_policy TO nexus_app;
GRANT UPDATE (active) ON lab_induction_policy TO nexus_app;
GRANT SELECT, INSERT ON lab_induction TO nexus_app;
GRANT UPDATE (valid_through,recorded_by,recorded_at,revoked_at) ON lab_induction TO nexus_app;
