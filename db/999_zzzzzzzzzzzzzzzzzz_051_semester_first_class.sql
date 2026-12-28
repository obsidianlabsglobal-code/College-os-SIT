-- No class of a subject before the class's new semester starts. The weekly timetable already begins on the first day (lib/semester-dates.ts);
-- this also covers a class moved to an earlier day and "Record attendance for a class you held", in the older build as well. The message is
-- written for people: the application shows an NX001 error as it is (lib/db.ts). Only a class moved with db/050 has a first day.
CREATE FUNCTION public.semester_first_class() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE starts date; held date;
BEGIN
  SELECT w.first_day,(lower(NEW.slot) AT TIME ZONE i.timezone)::date INTO starts,held FROM offering_semester w JOIN institution i ON i.id=w.institution_id
    WHERE w.institution_id=NEW.institution_id AND w.offering_id=NEW.offering_id;
  IF held < starts THEN
    RAISE EXCEPTION 'This subject belongs to the next semester, which starts on %. Choose that day or a later one, or a subject of the semester that runs now.',
      to_char(starts,'FMDD FMMonth YYYY') USING ERRCODE='NX001', CONSTRAINT='semester_first_class';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER semester_first_class BEFORE INSERT OR UPDATE OF slot,offering_id ON class_session FOR EACH ROW EXECUTE FUNCTION public.semester_first_class();
