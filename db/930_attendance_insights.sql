-- Attendance insights: the college-wide attendance minimum, shared read views, shortage alert state and mentor digests.

-- The minimum every subject is measured against unless the office set a planning target for that offering
-- (attendance_planning_target, db/012). No row means the built-in 75%, the university norm. Revisioned like planning targets.
CREATE TABLE attendance_minimum (
  institution_id uuid NOT NULL REFERENCES institution,
  revision integer NOT NULL CHECK (revision > 0),
  percent integer NOT NULL CHECK (percent BETWEEN 1 AND 100),
  actor_id text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,revision)
);
GRANT SELECT, INSERT ON attendance_minimum TO nexus_app;

-- Each student's mark in each conducted class, from that class's latest attendance revision (corrections replace earlier marks).
CREATE VIEW attendance_latest_mark AS
  SELECT s.institution_id,s.offering_id,s.id AS session_id,lower(s.slot) AS held_at,m.student_id,m.status
  FROM class_session s JOIN class_attendance_mark m ON (m.institution_id,m.session_id)=(s.institution_id,s.id)
  WHERE s.state='conducted' AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v
    WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id));

-- Present and recorded classes per student and offering.
CREATE VIEW attendance_standing AS
  SELECT institution_id,offering_id,student_id,count(*) FILTER (WHERE status='present')::int AS present,count(*)::int AS recorded
  FROM attendance_latest_mark GROUP BY institution_id,offering_id,student_id;

-- The percentage each offering is measured against: its planning target, else the college minimum, else 75.
CREATE VIEW attendance_offering_target AS
  SELECT o.institution_id,o.id AS offering_id,coalesce(p.percent,mn.percent,75) AS target,(p.percent IS NULL) AS college_minimum
  FROM offering o
  LEFT JOIN LATERAL (SELECT percent FROM attendance_planning_target t WHERE (t.institution_id,t.offering_id)=(o.institution_id,o.id)
    ORDER BY revision DESC LIMIT 1) p ON true
  LEFT JOIN LATERAL (SELECT percent FROM attendance_minimum a WHERE a.institution_id=o.institution_id ORDER BY revision DESC LIMIT 1) mn ON true;
GRANT SELECT ON attendance_latest_mark, attendance_standing, attendance_offering_target TO nexus_app;

-- Whether a student was last told they are below in a subject. An alert is sent on the change to below only, so a student
-- hears once per fall; recovering clears it, and a later fall alerts again.
CREATE TABLE attendance_shortage_state (
  institution_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  below boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,offering_id,student_id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
-- One digest per mentor per college-local day.
CREATE TABLE attendance_mentor_digest (
  institution_id uuid NOT NULL REFERENCES institution,
  mentor_id text NOT NULL REFERENCES "user",
  day date NOT NULL,
  PRIMARY KEY (institution_id,mentor_id,day)
);

-- The worker's run. Like mail_limit_notify (db/820), a notification needs an audit event and the worker role never writes
-- audit_event directly, so this definer function does it: metadata only (offering or college, student or mentor id, 'system').
-- The actor is one of the college's current office accounts because the check is made by the system, not by a person.
-- Idempotent: a second run in the same state sends nothing.
CREATE FUNCTION public.attendance_shortage_scan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
END $$;

REVOKE ALL ON FUNCTION public.attendance_shortage_scan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.attendance_shortage_scan() TO nexus_worker;

-- The two new notification kinds can be turned off like any other (keeps every kind db/579 allows).
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_kinds_check,
  ADD CONSTRAINT account_preference_muted_kinds_check CHECK (muted_kinds <@ ARRAY['assignment','reminder','result','class','correction','case',
    'attendance','request','followup','escalation','sport','partnership','meeting','attendance_shortage','attendance_digest']);

INSERT INTO worker_schedule (key,title,every) VALUES
  ('attendance-shortage','Tell students when a subject falls below the attendance minimum, and mentors once a day','1 hour');
