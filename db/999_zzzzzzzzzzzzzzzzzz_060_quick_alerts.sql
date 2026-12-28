-- Alerts within seconds on free hosting (docs/operation-nexus-ascension/SCHEDULED_WORK.md). Free hosting runs the worker once a night, so
-- a class cancelled at 10 was announced at 03:00 the next morning. Now the web request that queued the work also starts one small worker
-- pass after its own answer has been sent (lib/quick-alerts.ts). This file adds what that needs; nothing here sends anything.

-- 1. One row for the whole server: who holds the pass, since when recent work counts, and the server's own off switch.
--    since: work that became due before this moment is never sent by a quick pass; it is left to the nightly pass. The first quick pass sets it.
--    asked: every request that wanted a pass counts here, so the one that holds it knows to look once more before it lets go.
--    Stop it for the whole server: UPDATE quick_alert_pass SET enabled=false. Start again: SET enabled=true, since=NULL.
CREATE TABLE quick_alert_pass (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT true,
  since timestamptz,
  asked bigint NOT NULL DEFAULT 0,
  lease_token uuid,
  lease_until timestamptz,
  last_run_at timestamptz
);
INSERT INTO quick_alert_pass DEFAULT VALUES;
GRANT SELECT ON quick_alert_pass TO nexus_app, nexus_worker;
GRANT UPDATE (since,asked,lease_token,lease_until,last_run_at) ON quick_alert_pass TO nexus_app;

-- 2. The office's switch for its own college, beside the other channel switches. No row means on. quick_alerts_since is set each time it is
--    switched on again, so what waited while it was off is not announced in one go.
ALTER TABLE channel_setting ADD COLUMN quick_alerts boolean NOT NULL DEFAULT true, ADD COLUMN quick_alerts_since timestamptz;

-- 3. How the web app knows that a request queued work: the statement that adds a job answers with one INFO message on the same connection
--    (SQLSTATE NXJOB, no content). INFO always reaches the client, costs no query, and older builds ignore it. A trigger is the one
--    place every queued job passes, whichever page, action or function wrote the event.
CREATE FUNCTION public.job_queued_signal() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM added) THEN RAISE INFO USING ERRCODE='NXJOB', MESSAGE='nexus_jobs'; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.job_queued_signal() FROM PUBLIC;
CREATE TRIGGER job_queued_signal AFTER INSERT ON job REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION public.job_queued_signal();

-- 4. Two handlers ask "was this person already told about this record?" before they tell them: a renewal reminder (db/196, which as nexus_worker was
--    refused until now) and the two alerts about one assignment (N4). Who, what record, which kind and when; never the title or whether it was read.
GRANT SELECT (institution_id,recipient_id,entity_id,kind,created_at) ON notification TO nexus_worker;
