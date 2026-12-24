-- AD-029, OP-001: once a seating plan is published, its rooms are taken for that time. A class that is published or moved, a room
-- booking that is approved and an event booking that is confirmed are refused there, whichever page or service writes them. The
-- message is written for people: the application shows an NX001 error as it is (lib/db.ts). Publishing a plan takes the same room
-- locks as class publication and booking approval, so the two cannot pass each other. Recording a class afterwards, and rows that
-- already held the room, are not touched. No table or row changes, so the previous build keeps working.
CREATE FUNCTION public.exam_hall_kept() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  room uuid;
  held text;
BEGIN
  IF TG_TABLE_NAME = 'class_session' THEN
    IF NEW.state NOT IN ('published','conducted') OR NEW.recorded_after THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD.state IN ('published','conducted') AND OLD.room_id = NEW.room_id AND OLD.slot = NEW.slot THEN RETURN NEW; END IF;
    END IF;
    room := NEW.room_id;
  ELSE
    IF NEW.state <> (CASE TG_TABLE_NAME WHEN 'facility_booking' THEN 'approved' ELSE 'confirmed' END) THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD.state = NEW.state AND OLD.resource_id = NEW.resource_id AND OLD.slot = NEW.slot THEN RETURN NEW; END IF;
    END IF;
    room := NEW.resource_id;
  END IF;
  SELECT cr.name||' holds a published exam seating plan on '||to_char(lower(r.slot) AT TIME ZONE i.timezone,'FMDD Mon YYYY, FMHH12:MI AM')
      ||' to '||to_char(upper(r.slot) AT TIME ZONE i.timezone,'FMHH12:MI AM')||'. Choose another room or time.' INTO held
    FROM exam_seating_room r JOIN campus_resource cr ON (cr.institution_id,cr.id)=(r.institution_id,r.room_id) JOIN institution i ON i.id=r.institution_id
    WHERE r.institution_id = NEW.institution_id AND r.room_id = room AND r.live AND r.slot && NEW.slot AND upper(r.slot) > clock_timestamp()
    ORDER BY lower(r.slot) LIMIT 1;
  IF held IS NOT NULL THEN RAISE EXCEPTION '%', held USING ERRCODE = 'NX001', CONSTRAINT = 'exam_hall_kept'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.exam_hall_kept() FROM PUBLIC;
CREATE TRIGGER exam_hall_kept BEFORE INSERT OR UPDATE OF state,room_id,slot ON class_session FOR EACH ROW EXECUTE FUNCTION public.exam_hall_kept();
CREATE TRIGGER exam_hall_kept BEFORE INSERT OR UPDATE OF state,resource_id,slot ON facility_booking FOR EACH ROW EXECUTE FUNCTION public.exam_hall_kept();
CREATE TRIGGER exam_hall_kept BEFORE INSERT OR UPDATE OF state,resource_id,slot ON resource_booking FOR EACH ROW EXECUTE FUNCTION public.exam_hall_kept();
