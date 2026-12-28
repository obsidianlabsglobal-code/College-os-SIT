-- Bus trips make themselves (28 Dec). The office pressed "Create trips for the next 7 days" every week; now the nightly pass
-- does it too, by the same function, and neither makes a trip on a day the College OS calendar marks as a holiday.
-- Additive: the previous build runs unchanged on this schema. Its button still ignores holidays, and it reads none of the
-- new columns. It has no handler for the new schedule, so its pass marks that one as failed and carries on.

-- 1. Who made a trip -------------------------------------------------------------------------------------------------------
-- A trip the nightly pass made has no person behind it, so it says so instead of borrowing a name.
ALTER TABLE transport_trip
  ALTER COLUMN created_by DROP NOT NULL,
  ADD COLUMN made_automatically boolean NOT NULL DEFAULT false,
  -- Set when the office cancels a trip because the college is closed. While the trip is cancelled it may come back if the
  -- holiday is removed; a trip cancelled for any other reason never does. Once back, it stays set until riders were told.
  ADD COLUMN holiday_entry_id uuid,
  ADD CONSTRAINT transport_trip_maker CHECK (made_automatically = (created_by IS NULL)),
  ADD CONSTRAINT transport_trip_holiday FOREIGN KEY (institution_id,holiday_entry_id) REFERENCES calendar_entry;
GRANT UPDATE (holiday_entry_id) ON transport_trip TO nexus_app;

-- 2. The switch ------------------------------------------------------------------------------------------------------------
-- One row per college that ever used "Make trips automatically". No row means on.
CREATE TABLE transport_trip_setting (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  automatic boolean NOT NULL,
  changed_by text NOT NULL REFERENCES "user",
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT,INSERT ON transport_trip_setting TO nexus_app;
GRANT UPDATE (automatic,changed_by,changed_at) ON transport_trip_setting TO nexus_app;

-- 3. What should run -------------------------------------------------------------------------------------------------------
-- The college calendar's holiday on a day, or null: the rule of holidayOn (lib/academic-day.ts); a test compares the two.
CREATE FUNCTION public.transport_holiday(p_institution uuid,p_day date) RETURNS TABLE (id uuid,title text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT e.id,e.title FROM calendar_entry e WHERE e.institution_id=p_institution AND e.kind='holiday' AND e.withdrawn_at IS NULL
    AND p_day BETWEEN e.starts_on AND e.ends_on ORDER BY e.starts_on,e.id LIMIT 1;
$$;
-- Every departure of the active weekly services that is still to come, today and the next six days, with the day's holiday
-- and whether the day already has its trip. A cancelled trip counts as the day's trip, unless it was cancelled for a holiday.
CREATE FUNCTION public.transport_week(p_institution uuid)
RETURNS TABLE (schedule_id uuid,service_id uuid,route_id uuid,revision smallint,vehicle_id uuid,day date,departs_at timestamptz,holiday text,made boolean)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT x.id,x.service_id,x.route_id,x.revision,x.vehicle_id,d.day,(d.day+x.departure) AT TIME ZONE 'Asia/Kolkata',h.title,
    EXISTS (SELECT 1 FROM transport_trip t JOIN transport_schedule o ON (o.institution_id,o.id)=(t.institution_id,t.schedule_id)
      WHERE t.institution_id=x.institution_id AND t.route_id=x.route_id AND t.service_on=d.day
        AND (o.service_id=x.service_id OR t.scheduled_departure_at=(d.day+x.departure) AT TIME ZONE 'Asia/Kolkata')
        AND NOT (t.state='cancelled' AND t.holiday_entry_id IS NOT NULL))
  FROM transport_schedule x
  JOIN transport_vehicle v ON (v.institution_id,v.id)=(x.institution_id,x.vehicle_id)
  JOIN transport_route r ON (r.institution_id,r.id)=(x.institution_id,x.route_id)
  CROSS JOIN LATERAL (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date+n AS day FROM generate_series(0,6) n) d
  LEFT JOIN LATERAL public.transport_holiday(x.institution_id,d.day) h ON true
  WHERE x.institution_id=p_institution AND x.active AND v.active AND r.active AND r.published_revision=x.revision
    AND x.weekday=EXTRACT(ISODOW FROM d.day) AND (d.day+x.departure) AT TIME ZONE 'Asia/Kolkata'>clock_timestamp();
$$;
REVOKE ALL ON FUNCTION public.transport_holiday(uuid,date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.transport_week(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transport_holiday(uuid,date) TO nexus_app;
GRANT EXECUTE ON FUNCTION public.transport_week(uuid) TO nexus_app;

-- A current driver of the college (transportMemberSql in lib/transport/catalog.ts).
CREATE FUNCTION public.transport_current_member(p_institution uuid,p_account text,p_role text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=p_account AND m.role=p_role AND m.ended_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM account_suspension s WHERE s.institution_id=p_institution AND s.account_id=p_account AND s.lifted_at IS NULL);
$$;
-- Who drives a new trip: the main driver of the bus's NEXUS Driver phone, else the driver the college's bus list names.
CREATE FUNCTION public.transport_usual_driver(p_institution uuid,p_vehicle uuid,p_route uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(
    (SELECT p.primary_driver FROM transport_driver_phone p WHERE p.institution_id=p_institution AND p.vehicle_id=p_vehicle
      AND p.revoked_at IS NULL AND public.transport_current_member(p_institution,p.primary_driver,'driver') ORDER BY p.id LIMIT 1),
    (SELECT b.driver_id FROM transport_bus b WHERE b.institution_id=p_institution AND (b.route_id=p_route OR b.return_route_id=p_route)
      AND public.transport_current_member(p_institution,b.driver_id,'driver') ORDER BY b.sort,b.code LIMIT 1));
$$;
REVOKE ALL ON FUNCTION public.transport_current_member(uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.transport_usual_driver(uuid,uuid,uuid) FROM PUBLIC;

-- 4. Making the trips ------------------------------------------------------------------------------------------------------
-- The one function behind the office's button and the nightly pass. Makes the live trips of transport_week that are missing,
-- leaving holidays out. p_actor is the person who pressed the button, or null for the nightly pass (p_office then signs the
-- audit row, which the action's name and the 'system' mark show was automatic, as in db/971). Creates no notification and no
-- phone message. The route locks make the button and the pass count one after the other; whichever comes second finds the
-- trips made. Returns how many trips were added or came back. Nobody may call it directly: see the two functions below.
CREATE FUNCTION public.transport_fill_week(p_institution uuid,p_actor text,p_office text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_back uuid[];
  v_new uuid[];
BEGIN
  PERFORM 1 FROM transport_route r WHERE r.institution_id=p_institution AND r.active ORDER BY r.id FOR UPDATE;
  -- The holiday was removed: the trips the office cancelled for it run again, at the service's time and bus of today.
  WITH back AS (
    UPDATE transport_trip t SET state='scheduled',ended_at=NULL,schedule_id=w.schedule_id,vehicle_id=w.vehicle_id,scheduled_departure_at=w.departs_at,
      driver_id=CASE WHEN public.transport_current_member(p_institution,t.driver_id,'driver') THEN t.driver_id
        ELSE public.transport_usual_driver(p_institution,w.vehicle_id,w.route_id) END
    FROM public.transport_week(p_institution) w, transport_schedule o
    WHERE t.institution_id=p_institution AND t.state='cancelled' AND t.holiday_entry_id IS NOT NULL AND t.started_at IS NULL AND t.mode='live'
      AND w.holiday IS NULL AND NOT w.made AND (o.institution_id,o.id)=(t.institution_id,t.schedule_id) AND o.service_id=w.service_id
      AND (t.route_id,t.revision,t.service_on)=(w.route_id,w.revision,w.day)
      -- Two cancelled rows of one service on one day (a service changed meanwhile): only the newest-planned one comes back.
      AND t.id=(SELECT y.id FROM transport_trip y JOIN transport_schedule z ON (z.institution_id,z.id)=(y.institution_id,y.schedule_id)
        WHERE y.institution_id=p_institution AND y.route_id=t.route_id AND y.service_on=t.service_on AND z.service_id=w.service_id AND y.state='cancelled'
          AND y.holiday_entry_id IS NOT NULL AND y.revision=w.revision ORDER BY (y.schedule_id=w.schedule_id) DESC,y.id LIMIT 1)
    RETURNING t.id
  ) SELECT coalesce(array_agg(id),'{}') INTO v_back FROM back;
  WITH added AS (
    INSERT INTO transport_trip(institution_id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,driver_id,created_by,made_automatically)
    SELECT p_institution,w.schedule_id,w.route_id,w.revision,w.vehicle_id,w.day,w.departs_at,'live',
      public.transport_usual_driver(p_institution,w.vehicle_id,w.route_id),p_actor,p_actor IS NULL
    FROM public.transport_week(p_institution) w WHERE w.holiday IS NULL AND NOT w.made ORDER BY w.departs_at,w.schedule_id
    -- transport_trip_once (012) leaves out a day whose service has a trip under an earlier time or stop list.
    ON CONFLICT (institution_id,schedule_id,service_on) DO NOTHING RETURNING id
  ) SELECT coalesce(array_agg(id),'{}') INTO v_new FROM added;
  INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref)
    SELECT p_institution,coalesce(p_actor,p_office),x.id,
      CASE WHEN x.back THEN 'transport.trip_back_after_holiday' WHEN p_actor IS NULL THEN 'transport.trip_made_automatically' ELSE 'transport.trip_scheduled' END,
      CASE WHEN p_actor IS NULL THEN 'system' END
    FROM (SELECT unnest(v_back) AS id,true AS back UNION ALL SELECT unnest(v_new),false) x;
  RETURN cardinality(v_back)+cardinality(v_new);
END $$;
REVOKE ALL ON FUNCTION public.transport_fill_week(uuid,text,text) FROM PUBLIC;

-- The button: a current member of this college's transport office. The caller has checked the session and the live switch.
CREATE FUNCTION public.transport_make_week_trips(p_institution uuid,p_actor text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_actor IS NULL OR NOT public.transport_current_member(p_institution,p_actor,'transport') THEN
    RAISE EXCEPTION 'Only the transport office makes trips.' USING ERRCODE='42501';
  END IF;
  RETURN public.transport_fill_week(p_institution,p_actor,NULL);
END $$;
REVOKE ALL ON FUNCTION public.transport_make_week_trips(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transport_make_week_trips(uuid,text) TO nexus_app;

-- The nightly pass: the colleges with a weekly service that have not turned automatic trips off, then one college at a time,
-- so a long list or one college's trouble never holds up the others. The caller has checked the live switch.
CREATE FUNCTION public.transport_automatic_colleges() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.id FROM institution i WHERE EXISTS (SELECT 1 FROM transport_schedule x WHERE x.institution_id=i.id AND x.active)
    AND NOT EXISTS (SELECT 1 FROM transport_trip_setting s WHERE s.institution_id=i.id AND NOT s.automatic) ORDER BY i.id;
$$;
CREATE FUNCTION public.transport_make_trips_nightly(p_institution uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_office text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.transport_automatic_colleges() c WHERE c=p_institution) THEN RETURN 0; END IF;
  -- Whoever chose the setting, else a current transport office or college office account. A college with no office gets no trips.
  SELECT m.account_id INTO v_office FROM membership m WHERE m.institution_id=p_institution AND m.role IN ('transport','admin')
      AND public.transport_current_member(p_institution,m.account_id,m.role)
    ORDER BY (m.account_id=(SELECT s.changed_by FROM transport_trip_setting s WHERE s.institution_id=p_institution)) IS TRUE DESC,m.role DESC,m.account_id LIMIT 1;
  IF v_office IS NULL THEN RETURN 0; END IF;
  RETURN public.transport_fill_week(p_institution,NULL,v_office);
END $$;
REVOKE ALL ON FUNCTION public.transport_automatic_colleges() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.transport_make_trips_nightly(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transport_automatic_colleges() TO nexus_worker;
GRANT EXECUTE ON FUNCTION public.transport_make_trips_nightly(uuid) TO nexus_worker;

-- "Every hour" is once a night on the free host (docs/operation-nexus-ascension/SCHEDULED_WORK.md).
INSERT INTO worker_schedule (key,title,every) VALUES ('transport-trips','Bus trips for the next 7 days','1 hour');
