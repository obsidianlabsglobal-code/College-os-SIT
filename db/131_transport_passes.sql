CREATE TABLE transport_pass (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  route_id uuid NOT NULL,
  valid_from date NOT NULL,
  valid_to date NOT NULL,
  issued_by text NOT NULL REFERENCES "user",
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_by text REFERENCES "user",
  revoked_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,route_id) REFERENCES transport_route(institution_id,id),
  CHECK (valid_to >= valid_from AND valid_to <= valid_from+365),
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL))
);
CREATE UNIQUE INDEX transport_pass_one_released ON transport_pass(institution_id,student_id) WHERE revoked_at IS NULL;
GRANT SELECT,INSERT ON transport_pass TO nexus_app;
GRANT UPDATE (revoked_at,revoked_by) ON transport_pass TO nexus_app;
