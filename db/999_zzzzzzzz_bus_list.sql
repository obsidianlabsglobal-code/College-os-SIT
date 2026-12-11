-- Bus list (11 Dec): the college's own route sheet of buses, riders and pickup times, kept apart from the map-based
-- transport catalog (055_transport_catalog.sql), whose stops need a position. A sheet has no positions, so these tables
-- hold names and clock times only. A bus may point at a published transport_route (route_id) once the office has placed
-- its stops on the map; only then does the live trip feed expected times into the rider's stop rail.
-- Named 999_zzzzzzzz_ so it sorts after 999_zzzzzzz_study_block_move.sql.

CREATE TABLE transport_bus (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 30),
  area text NOT NULL CHECK (length(btrim(area)) BETWEEN 1 AND 80),
  driver_name text CHECK (driver_name IS NULL OR length(btrim(driver_name)) BETWEEN 1 AND 120),
  driver_phone text CHECK (driver_phone IS NULL OR driver_phone ~ '^[0-9]{7,15}$'),
  incharge_name text CHECK (incharge_name IS NULL OR length(btrim(incharge_name)) BETWEEN 1 AND 120),
  incharge_phone text CHECK (incharge_phone IS NULL OR incharge_phone ~ '^[0-9]{7,15}$'),
  plate text CHECK (plate IS NULL OR plate ~ '^[A-Z0-9][A-Z0-9 -]{1,18}[A-Z0-9]$'),
  route_id uuid,
  sort smallint NOT NULL DEFAULT 0 CHECK (sort BETWEEN 0 AND 999),
  import_notes text[] NOT NULL DEFAULT '{}' CHECK (cardinality(import_notes) <= 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,code),
  FOREIGN KEY (institution_id,route_id) REFERENCES transport_route
);
GRANT SELECT, INSERT ON transport_bus TO nexus_app;
GRANT UPDATE (area,driver_name,driver_phone,incharge_name,incharge_phone,plate,route_id,sort,import_notes) ON transport_bus TO nexus_app;

-- Pickup points in sheet order. A re-import keeps a point whose name matches (so riders who chose it keep it) and retires
-- the rest by clearing stop_order, so the change log can still name a point that is no longer on the list.
CREATE TABLE transport_bus_stop (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  bus_id uuid NOT NULL,
  stop_order smallint CHECK (stop_order IS NULL OR stop_order BETWEEN 1 AND 200),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  pickup_time time,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,bus_id,stop_order),
  FOREIGN KEY (institution_id,bus_id) REFERENCES transport_bus
);
GRANT SELECT, INSERT ON transport_bus_stop TO nexus_app;
GRANT UPDATE (stop_order,label,pickup_time) ON transport_bus_stop TO nexus_app;

-- Riders as the sheet lists them ('sheet') or as a student or teacher chose in the app ('self'). account_id is set only
-- when the import could match one account without doubt, or when the person chose the bus themselves.
CREATE TABLE transport_bus_rider (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  bus_id uuid NOT NULL,
  stop_id uuid,
  list_no smallint CHECK (list_no IS NULL OR list_no BETWEEN 0 AND 9999),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  year text CHECK (year IS NULL OR length(btrim(year)) BETWEEN 1 AND 40),
  kind text NOT NULL CHECK (kind IN ('student','faculty')),
  account_id text REFERENCES "user",
  source text NOT NULL CHECK (source IN ('sheet','self')),
  active boolean NOT NULL DEFAULT true,
  note text CHECK (note IS NULL OR length(note) <= 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,bus_id) REFERENCES transport_bus,
  FOREIGN KEY (institution_id,stop_id) REFERENCES transport_bus_stop,
  CHECK (source <> 'self' OR account_id IS NOT NULL)
);
CREATE INDEX transport_bus_rider_bus ON transport_bus_rider (institution_id,bus_id) WHERE active;
-- An account is on at most one bus at a time.
CREATE UNIQUE INDEX transport_bus_rider_one_bus ON transport_bus_rider (institution_id,account_id) WHERE active AND account_id IS NOT NULL;
GRANT SELECT, INSERT ON transport_bus_rider TO nexus_app;
GRANT UPDATE (bus_id,stop_id,account_id,source,active,note) ON transport_bus_rider TO nexus_app;

-- Every change a rider makes in the app, for the transport office to see and mark seen.
CREATE TABLE transport_bus_change (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  rider_id uuid NOT NULL,
  from_bus uuid,
  from_stop uuid,
  to_bus uuid NOT NULL,
  to_stop uuid,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  seen_at timestamptz,
  seen_by text REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,rider_id) REFERENCES transport_bus_rider,
  FOREIGN KEY (institution_id,from_bus) REFERENCES transport_bus,
  FOREIGN KEY (institution_id,from_stop) REFERENCES transport_bus_stop,
  FOREIGN KEY (institution_id,to_bus) REFERENCES transport_bus,
  FOREIGN KEY (institution_id,to_stop) REFERENCES transport_bus_stop,
  CHECK ((seen_at IS NULL) = (seen_by IS NULL))
);
CREATE INDEX transport_bus_change_recent ON transport_bus_change (institution_id,changed_at DESC);
GRANT SELECT, INSERT ON transport_bus_change TO nexus_app;
GRANT UPDATE (seen_at,seen_by) ON transport_bus_change TO nexus_app;
