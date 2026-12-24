-- College OS: how many alerts would the first nightly pass send? Reads only. Gives counts, never a name, title or id.
-- Works on the live schema before the update (dc2fd23e) and after it. The age limits are those of the new build.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '15s';

-- 1. By kind. will_send and most_alerts are "at most": the pass checks each one again when it runs.
WITH clock AS (SELECT CASE WHEN h.at > now() THEN h.at ELSE h.at + interval '1 day' END AS pass
    FROM (SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '21 hours 30 minutes') AT TIME ZONE 'UTC' AS at) h),
j AS (
  SELECT j.rule_key, j.institution_id AS i, e.entity_id AS x, e.occurred_at,
    EXISTS (SELECT 1 FROM automation_setting s WHERE s.institution_id=j.institution_id AND s.rule_key=j.rule_key AND s.state<>'active') AS paused,
    CASE
      WHEN j.rule_key IN ('notice-published-notify','grade-published-notify','request-resolved-notify','request-declined-notify','attendance-correction-decided',
        'case-closed-notify','sport-selected-notify','sport-declined-notify','sport-announcement-notify','meeting-moved-notify') AND c.pass-e.occurred_at > interval '7 days' THEN 'drop'
      WHEN j.rule_key='notice-published-notify' THEN CASE WHEN n.published_at IS NULL OR n.expires_on < (c.pass AT TIME ZONE 'Asia/Kolkata')::date THEN 'drop' ELSE 'send' END
      WHEN j.rule_key='meeting-moved-notify' THEN CASE WHEN mt.starts_at+make_interval(mins=>mt.duration_minutes) <= c.pass THEN 'drop' ELSE 'send' END
      WHEN j.rule_key='attendance-summary-prepare' THEN CASE WHEN c.pass-e.occurred_at > interval '3 days' THEN 'drop' ELSE 'send' END
      WHEN j.rule_key LIKE 'class-%' THEN CASE WHEN cs.id IS NULL OR upper(cs.slot) < c.pass-interval '24 hours'
        OR cs.state <> CASE WHEN j.rule_key='class-cancel-notify' THEN 'cancelled' ELSE 'published' END THEN 'drop' ELSE 'send' END
      WHEN j.rule_key IN ('assignment-published-notify','assignment-deadline-reminder') THEN CASE WHEN a.published_at IS NULL OR a.deadline <= c.pass THEN 'drop'
        WHEN j.rule_key='assignment-deadline-reminder' AND a.deadline > c.pass+interval '24 hours' THEN 'later' ELSE 'send' END
      WHEN j.rule_key IN ('request-submitted-route','request-sla-escalate') THEN CASE WHEN q.status IS DISTINCT FROM 'submitted' THEN 'drop'
        WHEN j.rule_key='request-sla-escalate' AND q.created_at > c.pass-interval '48 hours' THEN 'later' ELSE 'send' END
      WHEN j.rule_key='request-assigned-notify' THEN CASE WHEN q.status IN ('submitted','in_progress') THEN 'send' ELSE 'drop' END
      WHEN j.rule_key IN ('safety-escalate','case-assigned-notify') THEN CASE WHEN k.state NOT IN ('open','in_progress') THEN 'drop'
        WHEN j.rule_key='safety-escalate' AND (k.kind<>'safety' OR k.assigned_to IS NOT NULL OR k.state<>'open') THEN 'drop' ELSE 'send' END
      ELSE 'send' END AS fate,
    coalesce(cs.offering_id, a.offering_id) AS offering
  FROM job j CROSS JOIN clock c
  JOIN audit_event e ON e.institution_id=j.institution_id AND e.id=j.event_id
  LEFT JOIN class_session cs ON cs.institution_id=e.institution_id AND cs.id=e.entity_id
  LEFT JOIN assignment a ON a.institution_id=e.institution_id AND a.id=e.entity_id
  LEFT JOIN service_request q ON q.institution_id=e.institution_id AND q.id=e.entity_id
  LEFT JOIN case_record k ON k.institution_id=e.institution_id AND k.id=e.entity_id
  LEFT JOIN notice n ON n.institution_id=e.institution_id AND n.id=e.entity_id
  LEFT JOIN meeting mt ON mt.institution_id=e.institution_id AND mt.id=e.entity_id
  WHERE j.status IN ('queued','running') AND j.run_after <= c.pass)
SELECT rule_key, count(*) AS waiting, count(*) FILTER (WHERE fate='drop') AS too_late_dropped, count(*) FILTER (WHERE fate='later') AS put_off,
  count(*) FILTER (WHERE fate='send' AND paused) AS held_by_pause, count(*) FILTER (WHERE fate='send' AND NOT paused) AS will_send,
  coalesce(sum(CASE
    WHEN rule_key LIKE 'assignment-%' OR rule_key IN ('class-change-notify','class-cancel-notify','class-room-notify') THEN
      (SELECT count(*) FROM roster r WHERE r.institution_id=j.i AND r.offering_id=j.offering AND r.role='student' AND r.ended_at IS NULL)
    WHEN rule_key='notice-published-notify' THEN (SELECT count(DISTINCT m.account_id) FROM membership m WHERE m.institution_id=j.i AND m.ended_at IS NULL)
    WHEN rule_key='request-submitted-route' THEN (SELECT count(*) FROM membership m WHERE m.institution_id=j.i AND m.role='admin' AND m.ended_at IS NULL)
    WHEN rule_key IN ('request-sla-escalate','safety-escalate','partnership-renewal-remind') THEN
      (SELECT count(*) FROM membership m WHERE m.institution_id=j.i AND m.role IN ('admin','principal') AND m.ended_at IS NULL)
    ELSE 1 END) FILTER (WHERE fate='send' AND NOT paused),0) AS most_alerts,
  (extract(epoch FROM now()-min(occurred_at))/86400)::int AS oldest_days
FROM j GROUP BY rule_key ORDER BY most_alerts DESC, waiting DESC;

-- 2. By student: how many alerts would land in one inbox. "New notice" is counted for everybody, so this is also "at most".
WITH clock AS (SELECT CASE WHEN h.at > now() THEN h.at ELSE h.at + interval '1 day' END AS pass
    FROM (SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '21 hours 30 minutes') AT TIME ZONE 'UTC' AS at) h),
due AS (SELECT j.rule_key, j.institution_id AS i, e.entity_id AS x, e.occurred_at, c.pass FROM job j CROSS JOIN clock c
  JOIN audit_event e ON e.institution_id=j.institution_id AND e.id=j.event_id
  WHERE j.status IN ('queued','running') AND j.run_after <= c.pass AND NOT EXISTS
    (SELECT 1 FROM automation_setting s WHERE s.institution_id=j.institution_id AND s.rule_key=j.rule_key AND s.state<>'active')),
reach AS (
  SELECT d.i, r.account_id FROM due d JOIN class_session cs ON cs.institution_id=d.i AND cs.id=d.x
    JOIN roster r ON r.institution_id=d.i AND r.offering_id=cs.offering_id AND r.role='student' AND r.ended_at IS NULL
    WHERE d.rule_key IN ('class-change-notify','class-cancel-notify','class-room-notify') AND upper(cs.slot) >= d.pass-interval '24 hours'
      AND cs.state = CASE WHEN d.rule_key='class-cancel-notify' THEN 'cancelled' ELSE 'published' END
  UNION ALL
  SELECT d.i, r.account_id FROM due d JOIN assignment a ON a.institution_id=d.i AND a.id=d.x
    JOIN roster r ON r.institution_id=d.i AND r.offering_id=a.offering_id AND r.role='student' AND r.ended_at IS NULL
    WHERE a.published_at IS NOT NULL AND a.deadline > d.pass AND (d.rule_key='assignment-published-notify'
      OR (d.rule_key='assignment-deadline-reminder' AND a.deadline <= d.pass+interval '24 hours'))
  UNION ALL SELECT d.i, s.student_id FROM due d JOIN submission s ON s.institution_id=d.i AND s.id=d.x WHERE d.rule_key='grade-published-notify' AND d.pass-d.occurred_at <= interval '7 days'
  UNION ALL SELECT d.i, k.student_id FROM due d JOIN attendance_correction k ON k.institution_id=d.i AND k.id=d.x WHERE d.rule_key='attendance-correction-decided' AND d.pass-d.occurred_at <= interval '7 days'
  UNION ALL SELECT d.i, q.student_id FROM due d JOIN service_request q ON q.institution_id=d.i AND q.id=d.x
    WHERE d.rule_key IN ('request-resolved-notify','request-declined-notify') AND d.pass-d.occurred_at <= interval '7 days'
  UNION ALL SELECT d.i, m.account_id FROM due d JOIN membership m ON m.institution_id=d.i AND m.role='student' AND m.ended_at IS NULL
    JOIN notice n ON n.institution_id=d.i AND n.id=d.x AND n.published_at IS NOT NULL AND (n.expires_on IS NULL OR n.expires_on >= (d.pass AT TIME ZONE 'Asia/Kolkata')::date)
    WHERE d.rule_key='notice-published-notify' AND d.pass-d.occurred_at <= interval '7 days'),
each AS (SELECT count(*) AS n FROM reach GROUP BY i, account_id)
SELECT count(*) AS students_told, coalesce(max(n),0) AS most_for_one_student, percentile_disc(0.5) WITHIN GROUP (ORDER BY n) AS usual_for_one_student,
  count(*) FILTER (WHERE n > 5) AS students_over_5, count(*) FILTER (WHERE n > 20) AS students_over_20 FROM each;

-- 3. Not in the queue above: started by the new build's own checks, or already waiting to leave the app.
SELECT 'library: loans due within 2 days or overdue (one alert each)' AS what, count(*) AS n FROM custody_loan l
    WHERE l.returned_at IS NULL AND l.due_on <= current_date+3
UNION ALL SELECT 'library: people waiting for a book (told only if a copy is free)', count(*) FROM library_hold WHERE ended_at IS NULL
UNION ALL SELECT 'mentors who may get the attendance summary (one each)', count(DISTINCT (institution_id,account_id)) FROM section_mentor WHERE ended_at IS NULL
UNION ALL SELECT 'phone alerts waiting (notices and reminders stay silent 21:00 to 07:00)', count(*) FROM push_message
    WHERE phone_state='waiting' AND kind NOT IN ('safety','transport') AND created_at > now()-interval '18 hours'
UNION ALL SELECT 'staff emails waiting (these leave the app)', count(*) FROM channel_delivery WHERE channel='email' AND state IN ('queued','sending','failed')
UNION ALL SELECT 'safety texts waiting (these leave the app)', count(*) FROM channel_delivery WHERE channel='sms' AND state IN ('queued','sending','failed')
UNION ALL SELECT 'colleges with staff email on (then office alerts above are emailed too)', count(*) FROM channel_setting WHERE staff_email
UNION ALL SELECT 'colleges with safety texts on', count(*) FROM channel_setting WHERE safety_sms;
ROLLBACK;
