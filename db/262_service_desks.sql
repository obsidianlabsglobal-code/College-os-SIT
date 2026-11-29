-- OP-012 / OP-013: service requests are routed to the responsible desk. The office names the people on each desk (current office
-- staff only) and which desk handles each kind of request. A request goes to its kind's desk when that desk has a current member;
-- kinds without a rule, and desks with nobody on them, fall back to the general office. Desk members see their desk's queue first;
-- requests on a desk are claimed by and assigned to that desk's current members only. The general office is the whole office.
CREATE TABLE service_desk_member (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  desk text NOT NULL CHECK (desk IN ('examinations','accounts','library','transport')),
  account_id text NOT NULL REFERENCES "user",
  added_by text NOT NULL REFERENCES "user",
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_by text REFERENCES "user",
  removed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE UNIQUE INDEX service_desk_member_current ON service_desk_member (institution_id,desk,account_id) WHERE removed_at IS NULL;
GRANT SELECT, INSERT ON service_desk_member TO nexus_app;
GRANT UPDATE (removed_by,removed_at) ON service_desk_member TO nexus_app;

CREATE TABLE service_request_route (
  institution_id uuid NOT NULL REFERENCES institution,
  category text NOT NULL CHECK (category IN ('enrollment_letter','examinations','fees','library','transport','other')),
  desk text NOT NULL CHECK (desk IN ('general','examinations','accounts','library','transport')),
  updated_by text NOT NULL REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,category)
);
GRANT SELECT, INSERT ON service_request_route TO nexus_app;
GRANT UPDATE (desk,updated_by,updated_at) ON service_request_route TO nexus_app;

ALTER TABLE service_request
  ADD COLUMN category text NOT NULL DEFAULT 'enrollment_letter' CHECK (category IN ('enrollment_letter','examinations','fees','library','transport','other')),
  ADD COLUMN desk text NOT NULL DEFAULT 'general' CHECK (desk IN ('general','examinations','accounts','library','transport'));
CREATE INDEX service_request_desk ON service_request (institution_id,desk,status);
GRANT UPDATE (desk) ON service_request TO nexus_app;
GRANT SELECT ON service_desk_member TO nexus_worker;
