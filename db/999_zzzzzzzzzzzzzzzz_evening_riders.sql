-- Evening riders (Dec 16): a student's route choice is on the morning route, so the evening trip back from college found no
-- riders: no rider rows when the driver started, no countdowns or notices, and 0 riders per stop on the driver's screen.
-- transport_route_choice lists every choice twice where the bus also runs back: once on the morning route and once on the
-- evening route at the mirrored stop (db/999_zzzzzzzzzzzzzz_return_trips.sql). Readers that match a trip's route use it.
CREATE VIEW transport_route_choice WITH (security_invoker = true) AS
  SELECT p.institution_id,p.student_id,p.route_id,p.stop_id FROM transport_choice p
  UNION ALL
  SELECT p.institution_id,p.student_id,m.mirror_route_id,m.mirror_stop_id FROM transport_choice p
  JOIN transport_stop_mirror m ON (m.institution_id,m.route_id,m.stop_id)=(p.institution_id,p.route_id,p.stop_id);
GRANT SELECT ON transport_route_choice TO nexus_app;

-- A pin copied to the mirrored stop changes only the revisions still in use (the published one and those of scheduled or
-- running trips), the same rule the office's own pin changes follow, so finished trips keep the stops they ran with.
CREATE OR REPLACE FUNCTION transport_stop_mirror_place() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE transport_route_stop y SET lat=NEW.lat,lon=NEW.lon,placed_by=NEW.placed_by,placed_at=NEW.placed_at,confirmed=NEW.confirmed
  FROM transport_stop_mirror m
  WHERE m.institution_id=NEW.institution_id AND y.institution_id=NEW.institution_id
    AND ((m.route_id=NEW.route_id AND m.stop_id=NEW.stop_id AND y.route_id=m.mirror_route_id AND y.stop_id=m.mirror_stop_id)
      OR (m.mirror_route_id=NEW.route_id AND m.mirror_stop_id=NEW.stop_id AND y.route_id=m.route_id AND y.stop_id=m.stop_id))
    AND (y.revision IN (SELECT r.published_revision FROM transport_route r WHERE r.institution_id=y.institution_id AND r.id=y.route_id)
      OR y.revision IN (SELECT t.revision FROM transport_trip t WHERE t.institution_id=y.institution_id AND t.route_id=y.route_id
        AND t.state IN ('scheduled','active')))
    AND (y.lat,y.lon,y.placed_by,y.placed_at,y.confirmed) IS DISTINCT FROM (NEW.lat,NEW.lon,NEW.placed_by,NEW.placed_at,NEW.confirmed);
  RETURN NULL;
END $$;
