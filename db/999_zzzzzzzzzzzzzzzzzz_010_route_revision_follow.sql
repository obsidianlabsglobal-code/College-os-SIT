-- Route revisions instead of deleting stops (Dec 24). Joining two stops deleted the joined stop from the published revision,
-- which the foreign keys refuse once any trip recorded a rider or an arrival there, and which changed the stop list that
-- finished trips ran with. A change to a route's stops now writes the next published revision and leaves every older one as
-- it is. These two functions do the part the app role may not: moving weekly services and trips to that revision.
-- They check that the route and the stops belong to the college they are given; the caller checks the person's role in the
-- same transaction (lib/transport/bus-list.ts, lib/transport/catalog.ts).

-- Moves a route's weekly services and its coming trips to the published revision.
-- * A service row is pinned to the revision its past trips ran with, so it is retired and an equal one takes its place.
-- * Trips that have not started, from today on (scheduled ones, and cancelled ones so that they are not created again), move
--   with their riders, notices and replacement links; p_gone, when given, becomes p_kept there.
-- * Running, finished and started-then-cancelled trips are never touched. A coming trip with a record at a stop that the new
--   revision no longer has stays on its old revision too.
-- * Services leaving at p_departure_from leave at p_departure_to instead (a new time for the first stop).
-- Returns the number of trips moved.
CREATE FUNCTION public.transport_follow_revision(p_institution uuid, p_route uuid, p_gone uuid DEFAULT NULL, p_kept uuid DEFAULT NULL,
  p_departure_from time DEFAULT NULL, p_departure_to time DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_new smallint;
  v_old public.transport_schedule%ROWTYPE;
  v_id uuid;
  v_departure time;
  v_movable uuid[];
  v_moved integer;
  v_total integer := 0;
BEGIN
  SELECT r.published_revision INTO v_new FROM public.transport_route r
    JOIN public.transport_route_revision v ON (v.institution_id,v.route_id,v.revision)=(r.institution_id,r.id,r.published_revision)
    WHERE r.institution_id=p_institution AND r.id=p_route AND v.published_at IS NOT NULL FOR UPDATE OF r;
  IF v_new IS NULL THEN RAISE EXCEPTION 'This college has no such published route.' USING ERRCODE='42501'; END IF;
  IF (p_gone IS NULL) <> (p_kept IS NULL) OR p_gone=p_kept THEN RAISE EXCEPTION 'Name the joined stop and the stop that stays.'; END IF;
  IF p_gone IS NOT NULL AND (NOT EXISTS (SELECT 1 FROM public.transport_stop x WHERE (x.institution_id,x.route_id,x.id)=(p_institution,p_route,p_gone))
      OR NOT EXISTS (SELECT 1 FROM public.transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision,x.stop_id)=(p_institution,p_route,v_new,p_kept))) THEN
    RAISE EXCEPTION 'These stops are not on this route.' USING ERRCODE='42501';
  END IF;

  -- Lock first, look second: a notice written meanwhile is seen by the next statement.
  PERFORM 1 FROM public.transport_trip t WHERE t.institution_id=p_institution AND t.route_id=p_route AND t.revision<>v_new
    AND t.state IN ('scheduled','cancelled') AND t.started_at IS NULL
    AND t.service_on>=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date ORDER BY t.id FOR UPDATE;
  SELECT COALESCE(array_agg(t.id),'{}') INTO v_movable FROM public.transport_trip t
    WHERE t.institution_id=p_institution AND t.route_id=p_route AND t.revision<>v_new
      AND t.state IN ('scheduled','cancelled') AND t.started_at IS NULL
      AND t.service_on>=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
      AND NOT EXISTS (SELECT 1 FROM public.transport_stop_event e WHERE (e.institution_id,e.trip_id)=(t.institution_id,t.id))
      AND NOT EXISTS (SELECT 1 FROM (
          SELECT p.stop_id FROM public.transport_trip_rider p WHERE (p.institution_id,p.trip_id)=(t.institution_id,t.id)
          UNION SELECT d.stop_id FROM public.transport_disruption d WHERE (d.institution_id,d.trip_id)=(t.institution_id,t.id)
          UNION SELECT a.stop_id FROM public.transport_replacement a WHERE (a.institution_id,a.replacement_trip_id)=(t.institution_id,t.id)
        ) used WHERE NOT EXISTS (SELECT 1 FROM public.transport_route_stop x
          WHERE (x.institution_id,x.route_id,x.revision,x.stop_id)=(p_institution,p_route,v_new,CASE WHEN used.stop_id=p_gone THEN p_kept ELSE used.stop_id END)));

  FOR v_old IN
    SELECT s.* FROM public.transport_schedule s WHERE s.institution_id=p_institution AND s.route_id=p_route AND s.revision<>v_new
      AND (s.active OR EXISTS (SELECT 1 FROM public.transport_trip t WHERE (t.institution_id,t.schedule_id)=(s.institution_id,s.id) AND t.id=ANY(v_movable)))
    ORDER BY s.id FOR UPDATE
  LOOP
    v_departure := v_old.departure;
    IF v_old.departure=p_departure_from AND p_departure_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.transport_schedule s
        WHERE s.institution_id=p_institution AND s.route_id=p_route AND s.active AND s.weekday=v_old.weekday AND s.departure=p_departure_to) THEN
      v_departure := p_departure_to;
    END IF;
    IF v_old.active THEN
      UPDATE public.transport_schedule s SET active=false WHERE s.institution_id=p_institution AND s.id=v_old.id;
    END IF;
    INSERT INTO public.transport_schedule(institution_id,route_id,revision,vehicle_id,weekday,departure,active)
      VALUES (p_institution,p_route,v_new,v_old.vehicle_id,v_old.weekday,v_departure,v_old.active) RETURNING id INTO v_id;
    -- One statement, so the trip and the rows that name its revision change together and the foreign keys hold at its end.
    WITH moving AS (
      SELECT t.id FROM public.transport_trip t WHERE t.institution_id=p_institution AND t.schedule_id=v_old.id AND t.id=ANY(v_movable)
    ), trips AS (
      UPDATE public.transport_trip t SET schedule_id=v_id,revision=v_new,scheduled_departure_at=CASE WHEN v_departure=v_old.departure
          THEN t.scheduled_departure_at ELSE (t.service_on+v_departure) AT TIME ZONE 'Asia/Kolkata' END
      FROM moving m WHERE t.institution_id=p_institution AND t.id=m.id RETURNING t.id
    ), riders AS (
      UPDATE public.transport_trip_rider p SET revision=v_new,stop_id=CASE WHEN p.stop_id=p_gone THEN p_kept ELSE p.stop_id END
      FROM moving m WHERE p.institution_id=p_institution AND p.trip_id=m.id
    ), notices AS (
      UPDATE public.transport_disruption d SET revision=v_new,stop_id=CASE WHEN d.stop_id=p_gone THEN p_kept ELSE d.stop_id END
      FROM moving m WHERE d.institution_id=p_institution AND d.trip_id=m.id
    ), replacements AS (
      UPDATE public.transport_replacement a SET revision=v_new,stop_id=CASE WHEN a.stop_id=p_gone THEN p_kept ELSE a.stop_id END
      FROM moving m WHERE a.institution_id=p_institution AND a.replacement_trip_id=m.id
    ), forecasts AS (
      DELETE FROM public.transport_stop_forecast f USING moving m WHERE f.institution_id=p_institution AND f.trip_id=m.id
    ) SELECT count(*) INTO v_moved FROM trips;
    v_total := v_total+v_moved;
  END LOOP;
  RETURN v_total;
END $$;
REVOKE ALL ON FUNCTION public.transport_follow_revision(uuid,uuid,uuid,uuid,time,time) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transport_follow_revision(uuid,uuid,uuid,uuid,time,time) TO nexus_app;

-- Joins a stop into another of the same route: the next published revision is the current one without the joined stop, in
-- the same order, the stop that stays taking over a saved place when it has none. Same name and arguments as before, so the
-- previous build gets the safe behaviour too. Returns 0 when the published stop list does not have the joined stop.
CREATE OR REPLACE FUNCTION public.transport_join_route_stop(p_institution uuid, p_route uuid, p_stop uuid, p_into uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_old smallint;
  v_new smallint;
BEGIN
  SELECT r.published_revision INTO v_old FROM public.transport_route r WHERE r.institution_id=p_institution AND r.id=p_route FOR UPDATE;
  IF v_old IS NULL THEN RAISE EXCEPTION 'This college has no such published route.' USING ERRCODE='42501'; END IF;
  IF p_stop=p_into THEN RAISE EXCEPTION 'A stop cannot be joined with itself.'; END IF;
  IF (SELECT count(*) FROM public.transport_stop x WHERE x.institution_id=p_institution AND x.route_id=p_route AND x.id IN (p_stop,p_into)) <> 2 THEN
    RAISE EXCEPTION 'These stops are not on this route.' USING ERRCODE='42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.transport_trip t WHERE t.institution_id=p_institution AND t.route_id=p_route AND t.state='active') THEN
    RAISE EXCEPTION 'A trip on this route is running.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.transport_bus_stop b WHERE b.institution_id=p_institution AND b.route_id=p_route
      AND b.route_stop_id=p_stop AND b.stop_order IS NOT NULL) THEN
    RAISE EXCEPTION 'The bus list still shows this stop.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision,x.stop_id)=(p_institution,p_route,v_old,p_stop)) THEN
    RETURN 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.transport_route_stop x WHERE (x.institution_id,x.route_id,x.revision,x.stop_id)=(p_institution,p_route,v_old,p_into)) THEN
    RAISE EXCEPTION 'The stop that stays is missing from revision %.', v_old;
  END IF;
  -- Numbers from 16384 up are the map editor's drafts (lib/transport/route-revision.ts).
  IF v_old>=16383 THEN RAISE EXCEPTION 'This route has no revision number left.'; END IF;
  v_new := v_old+1;
  INSERT INTO public.transport_route_revision(institution_id,route_id,revision,published_at) VALUES (p_institution,p_route,v_new,clock_timestamp());
  INSERT INTO public.transport_route_stop(institution_id,route_id,revision,stop_id,stop_order,label,lat,lon,arrival_offset_min,placed_by,placed_at,confirmed)
    SELECT x.institution_id,x.route_id,v_new,x.stop_id,row_number() OVER (ORDER BY x.stop_order),x.label,COALESCE(x.lat,g.lat),COALESCE(x.lon,g.lon),
      x.arrival_offset_min,CASE WHEN g.stop_id IS NULL THEN x.placed_by ELSE g.placed_by END,CASE WHEN g.stop_id IS NULL THEN x.placed_at ELSE g.placed_at END,
      CASE WHEN g.stop_id IS NULL THEN x.confirmed ELSE g.confirmed END
    FROM public.transport_route_stop x
    LEFT JOIN public.transport_route_stop g ON (g.institution_id,g.route_id,g.revision,g.stop_id)=(x.institution_id,x.route_id,x.revision,p_stop)
      AND x.stop_id=p_into AND x.lat IS NULL AND g.lat IS NOT NULL
    WHERE x.institution_id=p_institution AND x.route_id=p_route AND x.revision=v_old AND x.stop_id<>p_stop;
  UPDATE public.transport_route r SET published_revision=v_new WHERE r.institution_id=p_institution AND r.id=p_route;
  DELETE FROM public.transport_stop_mirror m WHERE m.institution_id=p_institution
    AND ((m.route_id=p_route AND m.stop_id=p_stop) OR (m.mirror_route_id=p_route AND m.mirror_stop_id=p_stop));
  PERFORM public.transport_follow_revision(p_institution,p_route,p_stop,p_into);
  RETURN 1;
END $$;
