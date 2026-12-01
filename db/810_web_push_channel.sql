-- OP-011, TR-018, TR-019, TR-021, TR-022: free Web Push as an alerts channel beside staff email (SMS stays available but
-- off). push_message (db/037, db/575) becomes the phone outbox: every stored message for a member with a phone set up is
-- woken by the background worker outside any transaction, retried with backoff, and closed with a recorded outcome. The
-- push service still receives only an empty, VAPID-signed wake-up; the phone fetches its own messages from NEXUS.

-- The office switch. Phone alerts start on, because each member decides on their own phone whether to receive them, and
-- the bus approaching alert already used them; the office can switch them off and on again. A college without a row is on.
ALTER TABLE channel_setting ADD COLUMN web_push boolean NOT NULL DEFAULT true;

-- Outbox columns. waiting: due at next_attempt_at; failed with next_attempt_at set: a try failed and another is due;
-- failed with next_attempt_at NULL: given up; skipped: never sent (switched off, keys missing, too old, seen in the app
-- already, the member left, or the safety report got an owner first). Rows stored before this migration have no
-- next_attempt_at, so an old backlog is never woken.
ALTER TABLE push_message
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN lease_token uuid,
  ADD COLUMN error_category text CHECK (error_category IS NULL OR error_category ~ '^[a-z_]{1,40}$'),
  ADD COLUMN case_id uuid;
ALTER TABLE push_message DROP CONSTRAINT push_message_kind_check,
  ADD CONSTRAINT push_message_kind_check CHECK (kind IN ('bus','transport','safety'));
ALTER TABLE push_message DROP CONSTRAINT push_message_phone_state_check,
  ADD CONSTRAINT push_message_phone_state_check CHECK (phone_state IN ('waiting','sent','failed','no_phone','muted','skipped'));
-- Only the safety page names its report, so the worker can skip it once the report has an owner.
ALTER TABLE push_message ADD CONSTRAINT push_message_case_safety CHECK (case_id IS NULL OR kind='safety');
CREATE INDEX push_message_due ON push_message (next_attempt_at) WHERE phone_state IN ('waiting','failed') AND next_attempt_at IS NOT NULL;

-- Every insert path starts in a known state: a forged outcome, attempt count or lease is reset, a kind the member muted
-- for phones is recorded as muted, and anything else is due now. The safety page cannot be muted (it is policy, as the
-- safety text page is), so 'safety' is never in muted_push_kinds.
CREATE OR REPLACE FUNCTION public.push_message_subscription() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.phone_attempted_at := NULL;
  NEW.attempts := 0;
  NEW.lease_until := NULL;
  NEW.lease_token := NULL;
  NEW.error_category := NULL;
  NEW.phone_state := CASE WHEN EXISTS (SELECT 1 FROM account_preference p
    WHERE p.institution_id=NEW.institution_id AND p.account_id=NEW.account_id AND NEW.kind = ANY(p.muted_push_kinds)) THEN 'muted' ELSE 'waiting' END;
  NEW.next_attempt_at := CASE WHEN NEW.phone_state='waiting' THEN clock_timestamp() END;
  RETURN NEW;
END $$;

-- Wake listening workers once per statement; NOTIFY is delivered on commit, so a rolled-back alert wakes nobody.
CREATE FUNCTION public.push_message_wake() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_notify('nexus_jobs','');
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.push_message_wake() FROM PUBLIC;
CREATE TRIGGER push_message_wake AFTER INSERT ON push_message FOR EACH STATEMENT EXECUTE FUNCTION public.push_message_wake();

-- OP-011: the safety-escalate alert (an unowned safety report past the approved window) also pages the office and the
-- principal by phone. Only the fixed title and a link to Cases are stored; nothing from the report is copied.
CREATE FUNCTION public.notification_safety_push() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind<>'case' OR NEW.title<>'A safety report has no owner past the response window' THEN RETURN NULL; END IF;
  INSERT INTO push_message (institution_id,account_id,title,body,url,kind,case_id)
  SELECT NEW.institution_id,NEW.recipient_id,'Safety report has no owner',
    'A safety report passed its response window without an owner. Open Cases in NEXUS to assign one.',
    '/cases?institution='||NEW.institution_id::text||'&role='||r.role,'safety',NEW.entity_id
  FROM (SELECT min(m.role) AS role FROM membership m WHERE m.institution_id=NEW.institution_id AND m.account_id=NEW.recipient_id
    AND m.role IN ('admin','principal') AND m.ended_at IS NULL) r
  WHERE r.role IS NOT NULL
    AND EXISTS (SELECT 1 FROM case_record k WHERE k.institution_id=NEW.institution_id AND k.id=NEW.entity_id AND k.kind='safety');
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.notification_safety_push() FROM PUBLIC;
CREATE TRIGGER notification_safety_push AFTER INSERT ON notification FOR EACH ROW EXECUTE FUNCTION public.notification_safety_push();

-- The worker claims, sends and records outcomes, re-reading mutes at send time. The web app does the same for the
-- immediate bus-approaching wake-up (lib/push.ts sendPush), and the office switch.
GRANT UPDATE (phone_state,phone_attempted_at,attempts,next_attempt_at,lease_until,lease_token,error_category) ON push_message TO nexus_app, nexus_worker;
GRANT SELECT (institution_id,account_id,muted_push_kinds) ON account_preference TO nexus_worker;
