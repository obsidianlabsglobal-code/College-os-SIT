-- OP-003 / OP-004: the next person in a title's queue is told the moment a copy is free for them, and every borrower is reminded
-- before, on and after a due date. AI-013: two promises that a once-a-day worker pass never kept (the mentors' attendance
-- digest and the clean-up of old bus positions) now go out on the next pass. Additive: the previous build runs unchanged on
-- this schema. It ignores ready_at and library_copy_out, so on that build a lost copy counts as on the shelf, as before.

-- 1. Copies that left the shelf --------------------------------------------------------------------------------------------
-- A book returned damaged or reported lost ended its loan, so it counted as a free copy. One row per such copy now keeps it
-- out of the free count until the library desk puts it back on the shelf.
CREATE TABLE library_copy_out (
  institution_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  book_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('damaged','lost')),
  since timestamptz NOT NULL DEFAULT clock_timestamp(),
  restored_at timestamptz,
  restored_by text REFERENCES "user",
  PRIMARY KEY (institution_id,loan_id),
  FOREIGN KEY (institution_id,loan_id) REFERENCES custody_loan ON DELETE CASCADE,
  FOREIGN KEY (institution_id,book_id) REFERENCES library_item ON DELETE CASCADE,
  CHECK ((restored_at IS NULL) = (restored_by IS NULL))
);
CREATE INDEX library_copy_out_open ON library_copy_out (institution_id,book_id) WHERE restored_at IS NULL;
GRANT SELECT, INSERT ON library_copy_out TO nexus_app;
GRANT UPDATE (restored_at,restored_by) ON library_copy_out TO nexus_app;
-- Copies already reported lost, unless the title was lent again since (then the desk evidently has it).
INSERT INTO library_copy_out (institution_id,loan_id,book_id,reason,since)
  SELECT l.institution_id,l.id,l.book_id,'lost',l.returned_at FROM custody_loan l
  WHERE l.book_id IS NOT NULL AND l.condition='lost'
    AND NOT EXISTS (SELECT 1 FROM custody_loan x WHERE (x.institution_id,x.book_id)=(l.institution_id,l.book_id) AND x.issued_at>l.returned_at);

-- 2. Ready to collect -------------------------------------------------------------------------------------------------------
-- Set while a free copy is kept for this hold. No expiry: only the library desk decides to stop waiting for someone.
ALTER TABLE library_hold ADD COLUMN ready_at timestamptz;

-- The new kinds can be turned off like any other, in the app and on the phone.
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_kinds_check,
  ADD CONSTRAINT account_preference_muted_kinds_check CHECK (muted_kinds <@ ARRAY['assignment','reminder','result','class','correction','case',
    'attendance','request','followup','escalation','sport','partnership','meeting','attendance_shortage','attendance_digest','fee','library_hold','loan_due']);
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_push_kinds_check,
  ADD CONSTRAINT account_preference_muted_push_kinds_check CHECK (muted_push_kinds <@ ARRAY['bus','transport','fee','library_hold','loan_due']);
ALTER TABLE push_message DROP CONSTRAINT push_message_kind_check,
  ADD CONSTRAINT push_message_kind_check CHECK (kind IN ('bus','transport','safety','notice','fee','library_hold','loan_due'));

-- Whether someone can collect a copy or act on a reminder today: a current member whose access is not suspended.
CREATE FUNCTION public.library_member_current(p_institution uuid,p_account text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=p_account AND m.ended_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM account_suspension s WHERE s.institution_id=p_institution AND s.account_id=p_account AND s.lifted_at IS NULL);
$$;
-- Copies on the shelf: held, less those on loan, less those lost or waiting for repair.
CREATE FUNCTION public.library_copies_free(p_institution uuid,p_book uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT greatest(b.copies
    -(SELECT count(*)::int FROM custody_loan l WHERE (l.institution_id,l.book_id)=(b.institution_id,b.id) AND l.returned_at IS NULL)
    -(SELECT count(*)::int FROM library_copy_out o WHERE (o.institution_id,o.book_id)=(b.institution_id,b.id) AND o.restored_at IS NULL),0)
  FROM library_item b WHERE b.institution_id=p_institution AND b.id=p_book;
$$;
REVOKE ALL ON FUNCTION public.library_member_current(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.library_copies_free(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.library_member_current(uuid,text) TO nexus_app;
GRANT EXECUTE ON FUNCTION public.library_copies_free(uuid,uuid) TO nexus_app;
-- The two counts above and the reminders below read open loans, which had no index of their own.
CREATE INDEX custody_loan_open_book ON custody_loan (institution_id,book_id) WHERE returned_at IS NULL AND book_id IS NOT NULL;
CREATE INDEX custody_loan_open_due ON custody_loan (institution_id,due_on) WHERE returned_at IS NULL;

-- With N free copies, exactly N people hold a ready copy: those told already keep theirs, then the earliest in the queue.
-- Called inside the transaction that freed the copy; the title's row lock makes two returns at once count one after the other.
-- Each person is told once per copy kept for them. Returns the phone messages queued, so the caller can wake those phones
-- after it commits. Audit: metadata only (the title, the member, 'system').
CREATE FUNCTION public.library_hold_ready(p_institution uuid,p_book uuid,p_actor text) RETURNS TABLE (hold_id uuid,phone_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  book_title text;
  free integer;
  kept integer;
  hit record;
  event bigint;
BEGIN
  SELECT b.title INTO book_title FROM library_item b WHERE b.institution_id=p_institution AND b.id=p_book FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  free := library_copies_free(p_institution,p_book);
  -- Someone who left or is suspended, or a promise there is no copy for any more, gives the copy up.
  UPDATE library_hold h SET ready_at=NULL WHERE h.institution_id=p_institution AND h.book_id=p_book AND h.ended_at IS NULL AND h.ready_at IS NOT NULL
    AND h.id NOT IN (SELECT k.id FROM library_hold k WHERE k.institution_id=p_institution AND k.book_id=p_book AND k.ended_at IS NULL AND k.ready_at IS NOT NULL
      AND library_member_current(p_institution,k.member_id) ORDER BY k.ready_at,k.created_at,k.id LIMIT free);
  SELECT count(*) INTO kept FROM library_hold h WHERE h.institution_id=p_institution AND h.book_id=p_book AND h.ended_at IS NULL AND h.ready_at IS NOT NULL;
  FOR hit IN
    SELECT h.id,h.member_id,(SELECT m.role FROM membership m WHERE m.institution_id=p_institution AND m.account_id=h.member_id AND m.ended_at IS NULL
        ORDER BY (m.role='admin'),m.role LIMIT 1) AS role,
      coalesce((SELECT 'library_hold' = ANY(p.muted_kinds) FROM account_preference p WHERE p.institution_id=p_institution AND p.account_id=h.member_id),false) AS muted
    FROM library_hold h WHERE h.institution_id=p_institution AND h.book_id=p_book AND h.ended_at IS NULL AND h.ready_at IS NULL
      AND library_member_current(p_institution,h.member_id)
    ORDER BY h.created_at,h.id LIMIT greatest(free-kept,0)
  LOOP
    UPDATE library_hold h SET ready_at=clock_timestamp() WHERE h.institution_id=p_institution AND h.id=hit.id;
    INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
      VALUES (p_institution,p_actor,p_book,'library.copy_ready',hit.member_id,'system') RETURNING id INTO event;
    hold_id := hit.id; phone_id := NULL;
    IF NOT hit.muted THEN
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (p_institution,hit.member_id,event,'library_hold',hit.id,left('Ready to collect at the library desk: '||book_title,300)) ON CONFLICT DO NOTHING;
      INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
        SELECT p_institution,hit.member_id,'Your library book is ready',left(book_title||'. Collect it at the library desk.',300),
          '/facilities?institution='||p_institution||'&role='||hit.role||'#my-holds','library_hold'
        WHERE EXISTS (SELECT 1 FROM push_subscription s WHERE s.institution_id=p_institution AND s.account_id=hit.member_id)
        RETURNING id INTO phone_id;
    END IF;
    RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.library_hold_ready(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.library_hold_ready(uuid,uuid,text) TO nexus_app;

-- 3. Due and overdue reminders ----------------------------------------------------------------------------------------------
-- One row per loan, due date and stage: a renewal moves the due date, so its stages start again. "week" counts the weekly
-- overdue reminders (0 = the first, on days 1 to 7 after the due date).
CREATE TABLE loan_reminder (
  institution_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  due_on date NOT NULL,
  stage text NOT NULL CHECK (stage IN ('soon','today','overdue')),
  week integer NOT NULL DEFAULT 0 CHECK (week >= 0 AND (stage='overdue' OR week=0)),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,loan_id,due_on,stage,week),
  FOREIGN KEY (institution_id,loan_id) REFERENCES custody_loan ON DELETE CASCADE
);
GRANT SELECT ON loan_reminder TO nexus_app;

-- The worker's run, like fee_due_reminder_scan (db/971). It looks at today's stage only, in the college's own date, so nights
-- without a run neither lose the stage that applies now nor send the ones that passed. It also gives a free copy to the next
-- person where no desk action did (the first in the queue left the college or was suspended). Status only: no fine or penalty.
CREATE FUNCTION public.library_reminder_scan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  college record;
  hit record;
  event bigint;
  sent integer := 0;
  told integer;
BEGIN
  FOR college IN
    SELECT i.id,(clock_timestamp() AT TIME ZONE i.timezone)::date AS today,
      (SELECT m.account_id FROM membership m WHERE m.institution_id=i.id AND m.role='admin' AND m.ended_at IS NULL ORDER BY m.account_id LIMIT 1) AS actor
    FROM institution i ORDER BY i.id
  LOOP
    CONTINUE WHEN college.actor IS NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended('library-reminder:'||college.id::text,0));
    FOR hit IN SELECT DISTINCT h.book_id FROM library_hold h WHERE h.institution_id=college.id AND h.ended_at IS NULL ORDER BY h.book_id LOOP
      -- A title the desk is changing right now settles its own queue; never wait for it here.
      PERFORM 1 FROM library_item b WHERE b.institution_id=college.id AND b.id=hit.book_id FOR UPDATE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
      SELECT count(*) INTO told FROM library_hold_ready(college.id,hit.book_id,college.actor);
      sent := sent + told;
    END LOOP;
    FOR hit IN
      SELECT l.id,l.borrower_id,l.due_on,v.stage,v.week,left(coalesce(b.title,r.name),160) AS item,l.due_on-college.today AS days,
        (SELECT m.role FROM membership m WHERE m.institution_id=l.institution_id AND m.account_id=l.borrower_id AND m.ended_at IS NULL
          ORDER BY (m.role='admin'),m.role LIMIT 1) AS role
      FROM custody_loan l
      LEFT JOIN library_item b ON (b.institution_id,b.id)=(l.institution_id,l.book_id)
      LEFT JOIN campus_resource r ON (r.institution_id,r.id)=(l.institution_id,l.resource_id)
      CROSS JOIN LATERAL (SELECT CASE WHEN l.due_on>college.today THEN 'soon' WHEN l.due_on=college.today THEN 'today' ELSE 'overdue' END AS stage,
        CASE WHEN l.due_on<college.today THEN (college.today-l.due_on-1)/7 ELSE 0 END AS week) v
      WHERE l.institution_id=college.id AND l.returned_at IS NULL AND l.due_on<=college.today+2 AND library_member_current(l.institution_id,l.borrower_id)
        AND NOT EXISTS (SELECT 1 FROM loan_reminder x WHERE (x.institution_id,x.loan_id,x.due_on,x.stage,x.week)=(l.institution_id,l.id,l.due_on,v.stage,v.week))
        AND NOT EXISTS (SELECT 1 FROM account_preference p WHERE p.institution_id=l.institution_id AND p.account_id=l.borrower_id AND 'loan_due' = ANY(p.muted_kinds))
      ORDER BY l.due_on,l.id
    LOOP
      INSERT INTO loan_reminder (institution_id,loan_id,due_on,stage,week) VALUES (college.id,hit.id,hit.due_on,hit.stage,hit.week);
      INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
        VALUES (college.id,college.actor,hit.id,'loan.due_reminder',hit.borrower_id,'system') RETURNING id INTO event;
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (college.id,hit.borrower_id,event,'loan_due',hit.id,left(CASE hit.stage
          WHEN 'soon' THEN format('Due back %s: %s (%s).',CASE WHEN hit.days=1 THEN 'tomorrow' ELSE 'in '||hit.days||' days' END,hit.item,to_char(hit.due_on,'DD Mon YYYY'))
          WHEN 'today' THEN format('Due back today: %s.',hit.item)
          ELSE format('Overdue by %s: %s was due back on %s. Please return it.',CASE WHEN hit.days=-1 THEN '1 day' ELSE -hit.days||' days' END,hit.item,
            to_char(hit.due_on,'DD Mon YYYY')) END,300)) ON CONFLICT DO NOTHING;
      INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
        SELECT college.id,hit.borrower_id,CASE hit.stage WHEN 'soon' THEN 'Due back soon' WHEN 'today' THEN 'Due back today' ELSE 'Overdue: please return it' END,
          left(format('%s, due %s.',hit.item,to_char(hit.due_on,'DD Mon YYYY')),300),'/facilities?institution='||college.id||'&role='||hit.role||'#loans-title','loan_due'
        WHERE EXISTS (SELECT 1 FROM push_subscription s WHERE s.institution_id=college.id AND s.account_id=hit.borrower_id);
      sent := sent + 1;
    END LOOP;
  END LOOP;
  RETURN sent;
END $$;
REVOKE ALL ON FUNCTION public.library_reminder_scan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.library_reminder_scan() TO nexus_worker;

-- 4. Promises a single nightly pass never kept -------------------------------------------------------------------------------
-- attendance_shortage_scan (db/930) writes the mentors' digest only when it runs after 17:00 college time. A host whose one
-- daily pass is at 03:00 never does, so no mentor ever got one. This sends yesterday's digest on the next pass, only when no
-- run succeeded since 17:00 yesterday; a worker that runs all day finds nothing to do here. Same table, so one digest a day.
CREATE FUNCTION public.attendance_digest_catch_up() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  college record;
  hit record;
  event bigint;
  sent integer := 0;
  last_run timestamptz := (SELECT CASE WHEN w.last_outcome='succeeded' THEN w.last_finished_at END FROM worker_schedule w WHERE w.key='attendance-shortage');
BEGIN
  FOR college IN
    SELECT i.id,(clock_timestamp() AT TIME ZONE i.timezone)::date-1 AS day,
      (SELECT m.account_id FROM membership m WHERE m.institution_id=i.id AND m.role='admin' AND m.ended_at IS NULL ORDER BY m.account_id LIMIT 1) AS actor
    FROM institution i
    WHERE (clock_timestamp() AT TIME ZONE i.timezone)::time < time '17:00'
      AND coalesce(last_run < (((clock_timestamp() AT TIME ZONE i.timezone)::date-1)+time '17:00') AT TIME ZONE i.timezone,true)
    ORDER BY i.id
  LOOP
    CONTINUE WHEN college.actor IS NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended('attendance-shortage:'||college.id::text,0));
    FOR hit IN
      SELECT sm.account_id AS mentor,count(DISTINCT s.student_id)::int AS students,count(*)::int AS subjects
      FROM (SELECT DISTINCT institution_id,account_id,section_id FROM section_mentor WHERE institution_id=college.id AND ended_at IS NULL) sm
      JOIN membership fm ON (fm.institution_id,fm.account_id)=(sm.institution_id,sm.account_id) AND fm.role='faculty' AND fm.ended_at IS NULL
      JOIN offering o ON (o.institution_id,o.section_id)=(sm.institution_id,sm.section_id)
      JOIN attendance_standing s ON (s.institution_id,s.offering_id)=(o.institution_id,o.id)
      JOIN attendance_offering_target t ON (t.institution_id,t.offering_id)=(o.institution_id,o.id)
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(s.institution_id,s.offering_id,s.student_id) AND r.role='student' AND r.ended_at IS NULL
      WHERE 100*s.present < t.target*s.recorded
      GROUP BY sm.account_id ORDER BY sm.account_id
    LOOP
      INSERT INTO attendance_mentor_digest (institution_id,mentor_id,day) VALUES (college.id,hit.mentor,college.day) ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
        VALUES (college.id,college.actor,college.id,'attendance.mentor_digest',hit.mentor,'system') RETURNING id INTO event;
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (college.id,hit.mentor,event,'attendance_digest',college.id,left(format('Attendance up to %s: %s of your mentees %s below the minimum in %s %s.',
          to_char(college.day,'DD Mon'),hit.students,CASE WHEN hit.students=1 THEN 'is' ELSE 'are' END,hit.subjects,CASE WHEN hit.subjects=1 THEN 'subject' ELSE 'subjects' END),300))
        ON CONFLICT DO NOTHING;
      sent := sent + 1;
    END LOOP;
  END LOOP;
  RETURN sent;
END $$;
REVOKE ALL ON FUNCTION public.attendance_digest_catch_up() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.attendance_digest_catch_up() TO nexus_worker;

-- Bus positions are kept for 168 hours (docs/TRANSPORT_LOCAL_HANDOFF.md), but only scripts/transport-maintenance.ts deleted
-- them and nothing on the free host runs that script. The same two deletions, without its phone messages, which would only
-- be late at night. Bounded; the caller repeats while a full batch comes back.
CREATE FUNCTION public.transport_position_purge() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH old_position AS (
    SELECT institution_id,id FROM public.transport_position WHERE observed_at < statement_timestamp()-interval '168 hours'
    ORDER BY observed_at,institution_id,id LIMIT 5000 FOR UPDATE SKIP LOCKED
  ), gone_position AS (
    DELETE FROM public.transport_position p USING old_position e WHERE (p.institution_id,p.id)=(e.institution_id,e.id) RETURNING 1
  ), old_backup AS (
    SELECT institution_id,trip_id,student_id FROM public.transport_backup_fix WHERE sampled_at < statement_timestamp()-interval '30 seconds'
    ORDER BY sampled_at,institution_id,trip_id,student_id LIMIT 5000 FOR UPDATE SKIP LOCKED
  ), gone_backup AS (
    DELETE FROM public.transport_backup_fix b USING old_backup e
    WHERE (b.institution_id,b.trip_id,b.student_id)=(e.institution_id,e.trip_id,e.student_id) RETURNING 1
  )
  SELECT (SELECT count(*) FROM gone_position)::int+(SELECT count(*) FROM gone_backup)::int;
$$;
REVOKE ALL ON FUNCTION public.transport_position_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transport_position_purge() TO nexus_worker;

-- Hourly, like the others: the interval must stay well under a day, or a pass that starts a few minutes earlier than
-- yesterday's would find the schedule not due and skip a day.
INSERT INTO worker_schedule (key,title,every) VALUES
  ('library-reminders','Tell the next person when a library copy is free, and remind borrowers before, on and after the due date','1 hour'),
  ('transport-upkeep','Delete bus positions older than 7 days and list driver documents that expire in 7 or 30 days','1 hour');
