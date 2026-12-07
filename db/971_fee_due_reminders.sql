-- AD-013: fee due reminders. For an approved fee that is not yet fully reconciled, the worker tells the student once a few
-- days before the due date and once on the due date, in the app and (where the member allows it) on their phone.
-- Status only: the title states the fee, the date and whether it is paid; it carries no payment link and NEXUS moves no money.

-- One row per fee and stage, so every run after the first in a window sends nothing.
CREATE TABLE fee_due_reminder (
  institution_id uuid NOT NULL,
  fee_record_id uuid NOT NULL,
  stage text NOT NULL CHECK (stage IN ('before','due')),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,fee_record_id,stage),
  FOREIGN KEY (institution_id,fee_record_id) REFERENCES fee_record
);
GRANT SELECT ON fee_due_reminder TO nexus_app;

-- The new kind can be muted like any other, in the app and on the phone.
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_kinds_check,
  ADD CONSTRAINT account_preference_muted_kinds_check CHECK (muted_kinds <@ ARRAY['assignment','reminder','result','class','correction','case',
    'attendance','request','followup','escalation','sport','partnership','meeting','attendance_shortage','attendance_digest','fee']);
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_push_kinds_check,
  ADD CONSTRAINT account_preference_muted_push_kinds_check CHECK (muted_push_kinds <@ ARRAY['bus','transport','fee']);
ALTER TABLE push_message DROP CONSTRAINT push_message_kind_check,
  ADD CONSTRAINT push_message_kind_check CHECK (kind IN ('bus','transport','safety','notice','fee'));

-- The worker's run, like attendance_shortage_scan (db/930): a definer function writes the audit event (metadata only: the fee
-- record, the student, 'system') with one of the college's current office accounts as the actor, then the inbox item, then the
-- phone message. A member who muted fee reminders in the app gets neither; one who muted them only for phones gets the inbox
-- item and the push insert trigger records the phone message as muted.
-- shortcut: the "before" reminder window is a fixed 3 days for every college; make it an office setting if a college asks.
CREATE FUNCTION public.fee_due_reminder_scan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  college record;
  hit record;
  event bigint;
  sent integer := 0;
BEGIN
  FOR college IN
    SELECT i.id,(clock_timestamp() AT TIME ZONE i.timezone)::date AS today,
      (SELECT m.account_id FROM membership m WHERE m.institution_id=i.id AND m.role='admin' AND m.ended_at IS NULL ORDER BY m.account_id LIMIT 1) AS actor
    FROM institution i ORDER BY i.id
  LOOP
    CONTINUE WHEN college.actor IS NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended('fee-due-reminder:'||college.id::text,0));
    FOR hit IN
      SELECT f.id,f.student_id,f.label,f.amount_paise,f.due_on,v.stage,
        coalesce((SELECT sum(l.amount_paise) FROM fee_import_line l WHERE l.institution_id=f.institution_id
          AND ((l.result='matched' AND l.fee_record_id=f.id) OR (l.resolution='applied' AND l.applied_record_id=f.id))),0) AS reconciled
      FROM fee_record f
      CROSS JOIN LATERAL (SELECT CASE WHEN f.due_on=college.today THEN 'due' WHEN f.due_on-college.today BETWEEN 1 AND 3 THEN 'before' END AS stage) v
      JOIN membership m ON (m.institution_id,m.account_id)=(f.institution_id,f.student_id) AND m.role='student' AND m.ended_at IS NULL
      WHERE f.institution_id=college.id AND f.state='approved' AND v.stage IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM fee_due_reminder r WHERE (r.institution_id,r.fee_record_id,r.stage)=(f.institution_id,f.id,v.stage))
        AND NOT EXISTS (SELECT 1 FROM account_preference p WHERE (p.institution_id,p.account_id)=(f.institution_id,f.student_id) AND 'fee' = ANY(p.muted_kinds))
      ORDER BY f.due_on,f.id
    LOOP
      CONTINUE WHEN hit.reconciled >= hit.amount_paise;
      INSERT INTO fee_due_reminder (institution_id,fee_record_id,stage) VALUES (college.id,hit.id,hit.stage);
      INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
        VALUES (college.id,college.actor,hit.id,'fee.due_reminder',hit.student_id,'system') RETURNING id INTO event;
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (college.id,hit.student_id,event,'fee',hit.id,left(format('%s is due %s (%s). Status: %s.',hit.label,
          CASE WHEN hit.stage='due' THEN 'today' ELSE 'in '||(hit.due_on-college.today)||CASE WHEN hit.due_on-college.today=1 THEN ' day' ELSE ' days' END END,
          to_char(hit.due_on,'DD Mon YYYY'),CASE WHEN hit.reconciled>0 THEN 'part paid' ELSE 'not paid yet' END),300))
        ON CONFLICT DO NOTHING;
      INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
        VALUES (college.id,hit.student_id,left(CASE WHEN hit.stage='due' THEN 'Fee due today' ELSE 'Fee due soon' END,120),
          left(format('%s, due %s. Open NEXUS to see its status.',hit.label,to_char(hit.due_on,'DD Mon YYYY')),300),
          '/fees?institution='||college.id||'&role=student','fee');
      sent := sent + 1;
    END LOOP;
  END LOOP;
  RETURN sent;
END $$;
REVOKE ALL ON FUNCTION public.fee_due_reminder_scan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fee_due_reminder_scan() TO nexus_worker;

INSERT INTO worker_schedule (key,title,every) VALUES
  ('fee-due-reminders','Remind students of an approved, unpaid fee three days before its due date and on the day','1 hour');
