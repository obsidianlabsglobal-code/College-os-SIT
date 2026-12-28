-- The time a class was moved away from. A phone alert late in the evening may ring for a change to an early class of the next morning
-- (lib/push.ts). For a moved class that early class is the old time: a class moved at 21:30 from tomorrow 08:00 to next week has to reach the
-- student before they leave for it, and the new time alone says it can wait. Older builds ignore the column.
ALTER TABLE class_session ADD COLUMN moved_from timestamptz;
CREATE FUNCTION public.class_moved_from() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.moved_from := lower(OLD.slot);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.class_moved_from() FROM PUBLIC;
CREATE TRIGGER class_moved_from BEFORE UPDATE OF slot ON class_session FOR EACH ROW
  WHEN (lower(OLD.slot) IS DISTINCT FROM lower(NEW.slot)) EXECUTE FUNCTION public.class_moved_from();
