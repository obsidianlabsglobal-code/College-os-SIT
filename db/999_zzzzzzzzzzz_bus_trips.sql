-- Bus trips from the bus list (11 Dec). The college's bus list has stop names and clock times but no map positions, and its
-- buses must run live trips before anyone has placed a stop on a map. So a route stop may now wait for its position:
-- lat and lon are both empty until someone places it, and the trip, the driver phone and every rider view skip a stop with
-- no position. A position can come from the office (map), the driver's phone ("Reached stop" with a fresh GPS fix) or a
-- rider standing at the stop ("I'm at my stop now"). Phone-placed positions stay unconfirmed until the office checks them.
-- Named 999_zzzzzzzzzzz_ so it sorts after 999_zzzzzzzzzz_bus_alerts.sql.

ALTER TABLE transport_route_stop
  ALTER COLUMN lat DROP NOT NULL,
  ALTER COLUMN lon DROP NOT NULL,
  ADD COLUMN placed_by text CHECK (placed_by IN ('office','driver','rider')),
  ADD COLUMN placed_at timestamptz,
  ADD COLUMN confirmed boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT transport_route_stop_position_pair CHECK ((lat IS NULL) = (lon IS NULL)),
  ADD CONSTRAINT transport_route_stop_unplaced_unclaimed CHECK (lat IS NOT NULL OR (placed_by IS NULL AND placed_at IS NULL));
-- Positions are filled in or corrected in place on the published revision (stop ids, rider choices and trips stay put).
GRANT UPDATE (lat,lon,placed_by,placed_at,confirmed) ON transport_route_stop TO nexus_app;

-- A bus-list pickup point linked to the stable route stop the bus's trips use (set when the office gets buses ready).
ALTER TABLE transport_bus_stop
  ADD COLUMN route_id uuid,
  ADD COLUMN route_stop_id uuid,
  ADD CONSTRAINT transport_bus_stop_route_stop FOREIGN KEY (institution_id,route_id,route_stop_id) REFERENCES transport_stop,
  ADD CONSTRAINT transport_bus_stop_route_pair CHECK ((route_id IS NULL) = (route_stop_id IS NULL));
GRANT UPDATE (route_id,route_stop_id) ON transport_bus_stop TO nexus_app;

-- The driver account made (or found by phone) for a bus-list bus. "Create trips for the next 7 days" names this driver
-- on a trip when the bus has no NEXUS Driver phone yet; the phone's main driver still comes first.
ALTER TABLE transport_bus ADD COLUMN driver_id text REFERENCES "user";
GRANT UPDATE (driver_id) ON transport_bus TO nexus_app;

-- A rider's "save my stop's place" taps, kept only to limit them (a few a day per person). No location history: the
-- position itself goes on the stop, never here.
CREATE TABLE transport_stop_place_tap (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  route_id uuid NOT NULL,
  stop_id uuid NOT NULL,
  tapped_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,route_id,stop_id) REFERENCES transport_stop
);
CREATE INDEX transport_stop_place_tap_recent ON transport_stop_place_tap (institution_id,account_id,tapped_at DESC);
GRANT SELECT, INSERT ON transport_stop_place_tap TO nexus_app;

-- A student who moves to a bus that runs no route yet leaves the route they rode before (bus-list routes only).
GRANT DELETE ON transport_choice TO nexus_app;
