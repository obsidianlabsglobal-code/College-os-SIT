-- AD-023 and OP-011: staff email and safety SMS paging beside the in-app inbox. Each college switches the two channels
-- on or off (both start off). When a staff work notification is stored, a trigger captures the destination (the
-- account email, or the phone on file for the safety page) into a delivery row, so the least-privilege worker sends it
-- without ever reading account or person tables. The worker clears the destination and message once a row is finished.

CREATE TABLE channel_setting (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  staff_email boolean NOT NULL DEFAULT false,
  safety_sms boolean NOT NULL DEFAULT false,
  changed_by text NOT NULL REFERENCES "user"(id),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT, UPDATE ON channel_setting TO nexus_app;
GRANT SELECT ON channel_setting TO nexus_worker;

-- queued: waiting for its first try; sending: leased by a worker; failed: a try failed and another is due at
-- next_attempt_at; sent: the provider accepted it; dead: given up; skipped: never sent (switched off, no phone, the
-- report was already assigned, the person left the staff, or the provider was not configured).
CREATE TABLE channel_delivery (
  institution_id uuid NOT NULL REFERENCES institution,
  id bigint GENERATED ALWAYS AS IDENTITY,
  notification_id uuid NOT NULL,
  recipient_id text NOT NULL REFERENCES "user"(id),
  entity_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  purpose text NOT NULL CHECK (purpose IN ('staff_update','safety_page')),
  destination text CHECK (destination IS NULL OR length(destination) <= 254),
  message text CHECK (message IS NULL OR length(message) <= 300),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','sending','sent','failed','dead','skipped')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  lease_token uuid,
  provider text CHECK (provider IN ('console','resend','twilio')),
  provider_message_id text CHECK (provider_message_id IS NULL OR provider_message_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  error_category text CHECK (error_category IS NULL OR error_category ~ '^[a-z_]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,notification_id,channel),
  FOREIGN KEY (institution_id,notification_id) REFERENCES notification (institution_id,id) ON DELETE CASCADE,
  -- A finished row keeps no destination or message.
  CHECK (state NOT IN ('sent','dead','skipped') OR (destination IS NULL AND message IS NULL)),
  CHECK (state NOT IN ('queued','sending','failed') OR (destination IS NOT NULL AND message IS NOT NULL))
);
CREATE INDEX channel_delivery_due ON channel_delivery (next_attempt_at) WHERE state IN ('queued','sending','failed');
CREATE INDEX channel_delivery_recent ON channel_delivery (institution_id,created_at DESC);

-- The office read model and switch-off: counts and categories only; the app never needs the destination or message.
GRANT SELECT (institution_id,id,channel,purpose,state,attempts,provider,error_category,created_at,finished_at) ON channel_delivery TO nexus_app;
GRANT UPDATE (state,destination,message,error_category,lease_until,lease_token,finished_at) ON channel_delivery TO nexus_app;
-- The worker claims, sends and records outcomes. It cannot insert (only the trigger does) or delete.
GRANT SELECT ON channel_delivery TO nexus_worker;
GRANT UPDATE (state,attempts,next_attempt_at,lease_until,lease_token,provider,provider_message_id,error_category,destination,message,finished_at)
  ON channel_delivery TO nexus_worker;

-- Local and test text messages (console SMS adapter only), like dev_mailbox. Never used once Twilio is configured.
CREATE TABLE dev_sms (
  id bigserial PRIMARY KEY,
  to_phone text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT, DELETE ON dev_sms TO nexus_app, nexus_worker;
GRANT USAGE ON SEQUENCE dev_sms_id_seq TO nexus_app, nexus_worker;
-- The worker's console mail adapter stores staff email in the development mailbox.
GRANT INSERT ON dev_mailbox TO nexus_worker;
GRANT USAGE ON SEQUENCE dev_mailbox_id_seq TO nexus_worker;

-- Staff work kinds only, staff recipients only, and only for a college that switched the channel on. SMS is only the
-- safety page (the safety-escalate handler's alert on an unowned safety report) to the office and the principal.
CREATE FUNCTION public.notification_channel_enqueue() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  setting channel_setting;
  address text;
  phone text;
  queued boolean := false;
BEGIN
  IF NEW.kind NOT IN ('request','followup','escalation','case') THEN RETURN NULL; END IF;
  SELECT * INTO setting FROM channel_setting WHERE institution_id=NEW.institution_id;
  IF NOT FOUND OR NOT (setting.staff_email OR setting.safety_sms) THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=NEW.institution_id AND m.account_id=NEW.recipient_id
      AND m.role IN ('admin','principal','hod','faculty') AND m.ended_at IS NULL) THEN RETURN NULL; END IF;

  -- Email follows the member's own in-app choice: a kind they muted is not emailed either.
  IF setting.staff_email AND NOT EXISTS (SELECT 1 FROM account_preference p WHERE p.institution_id=NEW.institution_id
      AND p.account_id=NEW.recipient_id AND NEW.kind = ANY(p.muted_kinds)) THEN
    SELECT lower(btrim(u.email)) INTO address FROM "user" u WHERE u.id=NEW.recipient_id;
    INSERT INTO channel_delivery (institution_id,notification_id,recipient_id,entity_id,channel,purpose,destination,message,state,error_category,finished_at)
    SELECT NEW.institution_id,NEW.id,NEW.recipient_id,NEW.entity_id,'email','staff_update',v.destination,v.message,v.state,v.error,v.finished
    FROM (SELECT CASE WHEN ok THEN address END AS destination,CASE WHEN ok THEN NEW.title END AS message,
            CASE WHEN ok THEN 'queued' ELSE 'skipped' END AS state,CASE WHEN ok THEN NULL ELSE 'invalid_destination' END AS error,
            CASE WHEN ok THEN NULL ELSE clock_timestamp() END AS finished
          FROM (SELECT coalesce(address ~ '^[^\s@<>,;"()]+@[^\s@<>,;"()]+\.[^\s@<>,;"()]+$' AND length(address) <= 254,false) AS ok) c) v
    ON CONFLICT DO NOTHING;
    queued := true;
  END IF;

  -- The safety page is policy, not a subscription, so a muted 'case' kind does not stop it.
  IF setting.safety_sms AND NEW.kind='case' AND NEW.title='A safety report has no owner past the response window'
     AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=NEW.institution_id AND m.account_id=NEW.recipient_id
       AND m.role IN ('admin','principal') AND m.ended_at IS NULL)
     AND EXISTS (SELECT 1 FROM case_record k WHERE k.institution_id=NEW.institution_id AND k.id=NEW.entity_id AND k.kind='safety') THEN
    SELECT d.phone INTO phone FROM person_detail d WHERE d.institution_id=NEW.institution_id AND d.account_id=NEW.recipient_id;
    phone := replace(replace(phone,' ',''),'-','');
    INSERT INTO channel_delivery (institution_id,notification_id,recipient_id,entity_id,channel,purpose,destination,message,state,error_category,finished_at)
    VALUES (NEW.institution_id,NEW.id,NEW.recipient_id,NEW.entity_id,'sms','safety_page',
      CASE WHEN phone ~ '^\+[1-9][0-9]{7,14}$' THEN phone END,
      CASE WHEN phone ~ '^\+[1-9][0-9]{7,14}$' THEN NEW.title END,
      CASE WHEN phone ~ '^\+[1-9][0-9]{7,14}$' THEN 'queued' ELSE 'skipped' END,
      CASE WHEN phone IS NULL OR phone='' THEN 'no_phone' WHEN phone ~ '^\+[1-9][0-9]{7,14}$' THEN NULL ELSE 'invalid_destination' END,
      CASE WHEN phone ~ '^\+[1-9][0-9]{7,14}$' THEN NULL ELSE clock_timestamp() END)
    ON CONFLICT DO NOTHING;
    queued := true;
  END IF;
  IF queued THEN PERFORM pg_notify('nexus_jobs',''); END IF;  -- wake listening workers
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.notification_channel_enqueue() FROM PUBLIC;
CREATE TRIGGER notification_channel_enqueue AFTER INSERT ON notification FOR EACH ROW EXECUTE FUNCTION public.notification_channel_enqueue();
