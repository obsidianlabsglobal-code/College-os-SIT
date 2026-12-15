-- Joining a stop that the bus sheet lists twice (Dec 15): riders typed one place under several names ("Paper mill circle",
-- "Pepper mill circle"), so a route can list the same place two or three times. The office joins them into one stop: the
-- app moves the riders and route choices to the stop that stays and takes the other off the bus list; this function then
-- takes the joined stop out of the stop list that riders, drivers and the trips of the coming days use (the published
-- revision and any revision a scheduled trip uses). Older revisions keep it, so past trips still read whole.
-- It refuses while a trip on the route is running, while the bus list still shows the stop, when the stop that stays is
-- missing from a revision, and (through the foreign keys) when a trip already recorded something at the stop.
CREATE FUNCTION public.transport_join_route_stop(p_institution uuid, p_route uuid, p_stop uuid, p_into uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_revision smallint;
  v_count integer := 0;
BEGIN
  IF p_stop = p_into THEN RAISE EXCEPTION 'A stop cannot be joined with itself.'; END IF;
  IF EXISTS (SELECT 1 FROM public.transport_trip t WHERE t.institution_id=p_institution AND t.route_id=p_route AND t.state='active') THEN
    RAISE EXCEPTION 'A trip on this route is running.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.transport_bus_stop b WHERE b.institution_id=p_institution AND b.route_id=p_route
      AND b.route_stop_id=p_stop AND b.stop_order IS NOT NULL) THEN
    RAISE EXCEPTION 'The bus list still shows this stop.';
  END IF;
  FOR v_revision IN
    SELECT DISTINCT x.revision FROM public.transport_route_stop x
    WHERE x.institution_id=p_institution AND x.route_id=p_route AND x.stop_id=p_stop
      AND (x.revision IN (SELECT r.published_revision FROM public.transport_route r WHERE r.institution_id=p_institution AND r.id=p_route)
        OR x.revision IN (SELECT t.revision FROM public.transport_trip t WHERE t.institution_id=p_institution AND t.route_id=p_route
          AND t.state IN ('scheduled','active')))
  LOOP
    IF NOT EXISTS (SELECT 1 FROM public.transport_route_stop y WHERE y.institution_id=p_institution AND y.route_id=p_route
        AND y.revision=v_revision AND y.stop_id=p_into) THEN
      RAISE EXCEPTION 'The stop that stays is missing from revision %.', v_revision;
    END IF;
    DELETE FROM public.transport_route_stop x WHERE x.institution_id=p_institution AND x.route_id=p_route
      AND x.revision=v_revision AND x.stop_id=p_stop;
    v_count := v_count + 1;
  END LOOP;
  DELETE FROM public.transport_stop_mirror m WHERE m.institution_id=p_institution
    AND ((m.route_id=p_route AND m.stop_id=p_stop) OR (m.mirror_route_id=p_route AND m.mirror_stop_id=p_stop));
  RETURN v_count;
END $$;
REVOKE ALL ON FUNCTION public.transport_join_route_stop(uuid,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transport_join_route_stop(uuid,uuid,uuid,uuid) TO nexus_app;
