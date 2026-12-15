-- Evening trips back from college (Dec 15): a bus-list bus can also run its route backwards ("outbound"), from the college
-- to the first stop. The office keeps one stop list: the return route's stops mirror the morning stops in reverse, and a
-- pin placed on either reaches the other. Drop times are estimates from the morning gaps.
ALTER TABLE transport_bus ADD COLUMN return_route_id uuid;
ALTER TABLE transport_bus ADD CONSTRAINT transport_bus_return_route FOREIGN KEY (institution_id,return_route_id) REFERENCES transport_route;
GRANT UPDATE (return_route_id) ON transport_bus TO nexus_app;

CREATE TABLE transport_stop_mirror (
  institution_id uuid NOT NULL,
  route_id uuid NOT NULL,
  stop_id uuid NOT NULL,
  mirror_route_id uuid NOT NULL,
  mirror_stop_id uuid NOT NULL,
  PRIMARY KEY (institution_id,route_id,stop_id),
  UNIQUE (institution_id,mirror_route_id,mirror_stop_id),
  FOREIGN KEY (institution_id,route_id,stop_id) REFERENCES transport_stop,
  FOREIGN KEY (institution_id,mirror_route_id,mirror_stop_id) REFERENCES transport_stop
);
GRANT SELECT, INSERT ON transport_stop_mirror TO nexus_app;

-- A stop's place, set on the morning or the evening route, reaches its mirror. Only rows that differ change, so the copy
-- back finds nothing to do and the trigger stops.
CREATE FUNCTION transport_stop_mirror_place() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE transport_route_stop y SET lat=NEW.lat,lon=NEW.lon,placed_by=NEW.placed_by,placed_at=NEW.placed_at,confirmed=NEW.confirmed
  FROM transport_stop_mirror m
  WHERE m.institution_id=NEW.institution_id AND y.institution_id=NEW.institution_id
    AND ((m.route_id=NEW.route_id AND m.stop_id=NEW.stop_id AND y.route_id=m.mirror_route_id AND y.stop_id=m.mirror_stop_id)
      OR (m.mirror_route_id=NEW.route_id AND m.mirror_stop_id=NEW.stop_id AND y.route_id=m.route_id AND y.stop_id=m.stop_id))
    AND (y.lat,y.lon,y.placed_by,y.placed_at,y.confirmed) IS DISTINCT FROM (NEW.lat,NEW.lon,NEW.placed_by,NEW.placed_at,NEW.confirmed);
  RETURN NULL;
END $$;
CREATE TRIGGER transport_stop_mirror_place AFTER UPDATE OF lat,lon,placed_by,placed_at,confirmed ON transport_route_stop
  FOR EACH ROW WHEN ((OLD.lat,OLD.lon,OLD.placed_by,OLD.placed_at,OLD.confirmed) IS DISTINCT FROM (NEW.lat,NEW.lon,NEW.placed_by,NEW.placed_at,NEW.confirmed))
  EXECUTE FUNCTION transport_stop_mirror_place();
