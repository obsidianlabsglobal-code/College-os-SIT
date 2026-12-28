-- 1. Two more kinds of phone alert for students who switched phone alerts on: a class that was cancelled, moved or put in another room
--    ('class'), and work due within a day that they have not handed in ('reminder'). Written by the same jobs as the alerts in the app
--    (lib/automation.ts), sent by lib/push.ts. Each kind has its own switch on the Notifications page. Older builds ignore both.
ALTER TABLE push_message DROP CONSTRAINT push_message_kind_check;
ALTER TABLE push_message ADD CONSTRAINT push_message_kind_check CHECK (kind IN ('bus','transport','safety','notice','fee','library_hold','loan_due','class','reminder'));
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_push_kinds_check;
ALTER TABLE account_preference ADD CONSTRAINT account_preference_muted_push_kinds_check
  CHECK (muted_push_kinds <@ ARRAY['bus','transport','fee','library_hold','loan_due','class','reminder']);

-- What the alert is about, so it is looked at again when it is sent: a class that started, changed once more or is no longer theirs, and work
-- that was handed in, is dropped. session_revision is the class's revision the alert speaks of.
ALTER TABLE push_message ADD COLUMN session_id uuid, ADD COLUMN session_revision integer, ADD COLUMN assignment_id uuid,
  ADD CONSTRAINT push_message_session FOREIGN KEY (institution_id,session_id) REFERENCES class_session(institution_id,id) ON DELETE CASCADE,
  ADD CONSTRAINT push_message_assignment FOREIGN KEY (institution_id,assignment_id) REFERENCES assignment(institution_id,id) ON DELETE CASCADE,
  ADD CONSTRAINT push_message_about CHECK ((kind='class')=(session_id IS NOT NULL AND session_revision IS NOT NULL) AND (kind='reminder')=(assignment_id IS NOT NULL));
-- One phone alert for each person and change, and one for each piece of work, whichever job or retry comes first.
CREATE UNIQUE INDEX push_message_one_class ON push_message (institution_id,session_id,session_revision,account_id) WHERE session_id IS NOT NULL;
CREATE UNIQUE INDEX push_message_one_reminder ON push_message (institution_id,assignment_id,account_id) WHERE assignment_id IS NOT NULL;

-- 2. Shortage alerts and the mentors' daily digest leave out subjects of a semester the class has moved on from (offering_semester, db/…_050).
--    The bodies are otherwise the same as before.
CREATE OR REPLACE FUNCTION public.attendance_shortage_scan()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  college record;
  hit record;
  event bigint;
  sent integer := 0;
BEGIN
  FOR college IN
    SELECT i.id,i.timezone,(SELECT m.account_id FROM membership m WHERE m.institution_id=i.id AND m.role='admin' AND m.ended_at IS NULL
                 ORDER BY m.account_id LIMIT 1) AS actor
    FROM institution i ORDER BY i.id
  LOOP
    CONTINUE WHEN college.actor IS NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended('attendance-shortage:'||college.id::text,0));
    UPDATE attendance_shortage_state x SET below=false,changed_at=clock_timestamp()
      FROM attendance_standing s JOIN attendance_offering_target t USING (institution_id,offering_id)
      WHERE x.institution_id=college.id AND x.below AND (s.institution_id,s.offering_id,s.student_id)=(x.institution_id,x.offering_id,x.student_id)
        AND 100*s.present >= t.target*s.recorded;
    FOR hit IN
      SELECT s.offering_id,s.student_id,s.present,s.recorded,t.target,c.name AS course
      FROM attendance_standing s JOIN attendance_offering_target t USING (institution_id,offering_id)
      JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(s.institution_id,s.offering_id,s.student_id) AND r.role='student' AND r.ended_at IS NULL
      JOIN membership m ON (m.institution_id,m.account_id)=(s.institution_id,s.student_id) AND m.role='student' AND m.ended_at IS NULL
      LEFT JOIN attendance_shortage_state x ON (x.institution_id,x.offering_id,x.student_id)=(s.institution_id,s.offering_id,s.student_id)
      JOIN offering_semester w ON (w.institution_id,w.offering_id)=(s.institution_id,s.offering_id) AND w.phase<>'earlier'
      WHERE s.institution_id=college.id AND 100*s.present < t.target*s.recorded AND x.below IS NOT TRUE
      ORDER BY s.offering_id,s.student_id
    LOOP
      INSERT INTO attendance_shortage_state (institution_id,offering_id,student_id,below) VALUES (college.id,hit.offering_id,hit.student_id,true)
        ON CONFLICT (institution_id,offering_id,student_id) DO UPDATE SET below=true,changed_at=clock_timestamp();
      INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
        VALUES (college.id,college.actor,hit.offering_id,'attendance.shortage_alert',hit.student_id,'system') RETURNING id INTO event;
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (college.id,hit.student_id,event,'attendance_shortage',hit.offering_id,left(format('%s attendance is %s%%, below the %s%% minimum. %s',
          hit.course,round(100.0*hit.present/hit.recorded,1),hit.target,
          CASE WHEN hit.target=100 THEN 'Talk to your teacher or mentor about what you can do.'
            ELSE format('Attend the next %s classes to get back to %s%%.',ceil((hit.target*hit.recorded-100*hit.present)::numeric/(100-hit.target)),hit.target) END),300))
        ON CONFLICT DO NOTHING;
      sent := sent + 1;
    END LOOP;
    -- Mentor digest once a day, after classes (17:00 college time), only when at least one mentee is below somewhere.
    CONTINUE WHEN (clock_timestamp() AT TIME ZONE college.timezone)::time < time '17:00';
    FOR hit IN
      SELECT sm.account_id AS mentor,count(DISTINCT s.student_id)::int AS students,count(*)::int AS subjects
      FROM (SELECT DISTINCT institution_id,account_id,section_id FROM section_mentor WHERE institution_id=college.id AND ended_at IS NULL) sm
      JOIN membership fm ON (fm.institution_id,fm.account_id)=(sm.institution_id,sm.account_id) AND fm.role='faculty' AND fm.ended_at IS NULL
      JOIN offering o ON (o.institution_id,o.section_id)=(sm.institution_id,sm.section_id)
      JOIN attendance_standing s ON (s.institution_id,s.offering_id)=(o.institution_id,o.id)
      JOIN attendance_offering_target t ON (t.institution_id,t.offering_id)=(o.institution_id,o.id)
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(s.institution_id,s.offering_id,s.student_id) AND r.role='student' AND r.ended_at IS NULL
      JOIN offering_semester w ON (w.institution_id,w.offering_id)=(o.institution_id,o.id) AND w.phase<>'earlier'
      WHERE 100*s.present < t.target*s.recorded
      GROUP BY sm.account_id ORDER BY sm.account_id
    LOOP
      INSERT INTO attendance_mentor_digest (institution_id,mentor_id,day)
        VALUES (college.id,hit.mentor,(clock_timestamp() AT TIME ZONE college.timezone)::date) ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
        VALUES (college.id,college.actor,college.id,'attendance.mentor_digest',hit.mentor,'system') RETURNING id INTO event;
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (college.id,hit.mentor,event,'attendance_digest',college.id,left(format('Attendance today: %s of your mentees %s below the minimum in %s %s.',
          hit.students,CASE WHEN hit.students=1 THEN 'is' ELSE 'are' END,hit.subjects,CASE WHEN hit.subjects=1 THEN 'subject' ELSE 'subjects' END),300))
        ON CONFLICT DO NOTHING;
      sent := sent + 1;
    END LOOP;
  END LOOP;
  RETURN sent;
END $function$
;
CREATE OR REPLACE FUNCTION public.attendance_digest_catch_up()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
      JOIN offering_semester w ON (w.institution_id,w.offering_id)=(o.institution_id,o.id) AND w.phase<>'earlier'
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
END $function$
;
