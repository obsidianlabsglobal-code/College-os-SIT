-- The day a new version goes live tells nobody anything by itself. A page view may send due reminders (205), but the first ones after this
-- change are the night's: page views start with them two hours after the next nightly run (21:30 UTC, lib/cron-worker.ts), whether or not it ran.
ALTER TABLE quick_alert_pass ADD COLUMN reminders_from timestamptz;
UPDATE quick_alert_pass SET reminders_from=(date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC'-interval '21 hours 30 minutes')+interval '1 day 23 hours 30 minutes') AT TIME ZONE 'UTC';

-- A phone alert about a fee opens the student's own fee page; /fees is a made-up example that students never get.
DO $$
DECLARE code text := pg_get_functiondef('public.fee_due_reminder_scan()'::regprocedure);
BEGIN
  IF position('''/fees?institution=''' IN code) = 0 THEN RAISE EXCEPTION 'fee_due_reminder_scan: the link was not found'; END IF;
  EXECUTE replace(code,'''/fees?institution=''','''/finance?institution=''');
END $$;
UPDATE push_message SET url=replace(url,'/fees?','/finance?') WHERE kind='fee' AND phone_state IN ('waiting','failed') AND url LIKE '/fees?%';
