-- One bus, one direction, one planned run per service per day (Dec 24). A weekly service is written as a new row whenever its
-- stops or its time change, so a day that was finished or cancelled on the old row could get a second trip from the new one.
-- service_id names the service itself: every row that carries on the same service shares it. A day's trip is refused when the
-- service already has one that day, whatever its state and whichever build asks. Two services on one day (two departures)
-- have two service ids and still both run.

ALTER TABLE transport_schedule ADD COLUMN service_id uuid;
-- Rows of one route, weekday and departure time are one service: at most one of them is active (transport_schedule_active_slot).
UPDATE transport_schedule s SET service_id=x.first FROM (SELECT institution_id,id,
    first_value(id) OVER (PARTITION BY institution_id,route_id,weekday,departure ORDER BY active DESC,id) AS first FROM transport_schedule) x
  WHERE (x.institution_id,x.id)=(s.institution_id,s.id);
ALTER TABLE transport_schedule ALTER COLUMN service_id SET NOT NULL;
CREATE UNIQUE INDEX transport_schedule_active_service ON transport_schedule (institution_id,service_id) WHERE active;

-- A service added by hand carries on a retired one of the same route and weekday, if that has no active row: the one that
-- left at the same time, or else the same bus's nearest one within the hour (the office retired it to change its time).
CREATE FUNCTION public.transport_schedule_service() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.service_id IS NULL AND NEW.active THEN
    SELECT s.service_id INTO NEW.service_id FROM public.transport_schedule s
      WHERE s.institution_id=NEW.institution_id AND s.route_id=NEW.route_id AND s.weekday=NEW.weekday AND NOT s.active
        AND (s.departure=NEW.departure OR (s.vehicle_id=NEW.vehicle_id AND abs(extract(epoch FROM s.departure-NEW.departure))<=3600))
        AND NOT EXISTS (SELECT 1 FROM public.transport_schedule a WHERE a.institution_id=s.institution_id AND a.service_id=s.service_id AND a.active)
      ORDER BY abs(extract(epoch FROM s.departure-NEW.departure)),
        (SELECT max(t.service_on) FROM public.transport_trip t WHERE (t.institution_id,t.schedule_id)=(s.institution_id,s.id)) DESC NULLS LAST,s.id LIMIT 1;
  END IF;
  NEW.service_id := coalesce(NEW.service_id,NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER transport_schedule_service BEFORE INSERT ON transport_schedule FOR EACH ROW EXECUTE FUNCTION public.transport_schedule_service();

-- The guard. The row is left out rather than refused with an error, so "create the week's trips" of either build makes the
-- other days' trips. The same service row on the same day is left to the unique key that already covers it. The route lock,
-- which both builds hold already, makes two requests at once count one after the other.
CREATE FUNCTION public.transport_trip_once() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM public.transport_route r WHERE r.institution_id=NEW.institution_id AND r.id=NEW.route_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.transport_trip t
      JOIN public.transport_schedule o ON (o.institution_id,o.id)=(t.institution_id,t.schedule_id)
      JOIN public.transport_schedule n ON n.institution_id=NEW.institution_id AND n.id=NEW.schedule_id
      WHERE t.institution_id=NEW.institution_id AND t.route_id=NEW.route_id AND t.service_on=NEW.service_on AND t.schedule_id<>NEW.schedule_id
        AND (o.service_id=n.service_id OR t.scheduled_departure_at=NEW.scheduled_departure_at)) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER transport_trip_once BEFORE INSERT ON transport_trip FOR EACH ROW EXECUTE FUNCTION public.transport_trip_once();
CREATE INDEX transport_trip_route_day ON transport_trip (institution_id,route_id,service_on);

-- Trips that were planned on a retired row of this service and have not started leave with the row that carries it on.
CREATE FUNCTION public.transport_take_over_trips(p_institution uuid, p_schedule uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_new public.transport_schedule%ROWTYPE;
  v_moved uuid[];
BEGIN
  SELECT s.* INTO v_new FROM public.transport_schedule s WHERE s.institution_id=p_institution AND s.id=p_schedule AND s.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'This college has no such weekly service.' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.transport_route r WHERE r.institution_id=p_institution AND r.id=v_new.route_id FOR UPDATE;
  WITH moved AS (
    UPDATE public.transport_trip t SET schedule_id=v_new.id,vehicle_id=v_new.vehicle_id,
      scheduled_departure_at=(t.service_on+v_new.departure) AT TIME ZONE 'Asia/Kolkata'
    FROM public.transport_schedule o
    WHERE t.institution_id=p_institution AND t.route_id=v_new.route_id AND t.revision=v_new.revision AND t.state='scheduled' AND t.started_at IS NULL
      AND t.service_on>=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
      AND (o.institution_id,o.id)=(t.institution_id,t.schedule_id) AND o.service_id=v_new.service_id AND NOT o.active
      AND NOT EXISTS (SELECT 1 FROM public.transport_trip x WHERE (x.institution_id,x.schedule_id,x.service_on)=(t.institution_id,v_new.id,t.service_on))
    RETURNING t.id
  ) SELECT coalesce(array_agg(id),'{}') INTO v_moved FROM moved;
  DELETE FROM public.transport_stop_forecast f WHERE f.institution_id=p_institution AND f.trip_id=ANY(v_moved);
  RETURN cardinality(v_moved);
END $$;
REVOKE ALL ON FUNCTION public.transport_take_over_trips(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transport_take_over_trips(uuid,uuid) TO nexus_app;

-- The function of 010 with one change: the row that takes a service's place keeps its service_id.
CREATE OR REPLACE FUNCTION public.transport_follow_revision(p_institution uuid, p_route uuid, p_gone uuid DEFAULT NULL, p_kept uuid DEFAULT NULL,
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
    INSERT INTO public.transport_schedule(institution_id,route_id,revision,vehicle_id,weekday,departure,active,service_id)
      VALUES (p_institution,p_route,v_new,v_old.vehicle_id,v_old.weekday,v_departure,v_old.active,v_old.service_id) RETURNING id INTO v_id;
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
