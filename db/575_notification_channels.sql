-- SL-011: subscriptions per kind and per channel. In-app mutes stay in muted_kinds; phone mutes are kept beside them.
ALTER TABLE account_preference
  ADD COLUMN muted_push_kinds text[] NOT NULL DEFAULT '{}' CHECK (muted_push_kinds <@ ARRAY['bus','transport']);
GRANT UPDATE (muted_push_kinds) ON account_preference TO nexus_app;

-- Each phone message records its kind and what happened when NEXUS tried to deliver it to the member's phone.
-- waiting: stored, no wake-up sent; sent: the push service accepted a wake-up; failed: no phone could be reached;
-- no_phone: no phone was set up; muted: the member turned this kind off for phones, so no phone is woken or shown it.
ALTER TABLE push_message
  ADD COLUMN kind text NOT NULL DEFAULT 'transport' CHECK (kind IN ('bus','transport')),
  ADD COLUMN phone_state text NOT NULL DEFAULT 'waiting' CHECK (phone_state IN ('waiting','sent','failed','no_phone','muted')),
  ADD COLUMN phone_attempted_at timestamptz;
GRANT UPDATE (phone_state,phone_attempted_at) ON push_message TO nexus_app;
CREATE INDEX push_message_history ON push_message (institution_id,account_id,created_at DESC);

-- Every insert path (the web app, the worker's scheduled maintenance) starts in a known state, and a kind the member
-- muted for phones is recorded as muted at the moment it is queued.
CREATE FUNCTION public.push_message_subscription() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.phone_attempted_at := NULL;
  NEW.phone_state := CASE WHEN EXISTS (SELECT 1 FROM account_preference p
    WHERE p.institution_id=NEW.institution_id AND p.account_id=NEW.account_id AND NEW.kind = ANY(p.muted_push_kinds)) THEN 'muted' ELSE 'waiting' END;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.push_message_subscription() FROM PUBLIC;
CREATE TRIGGER push_message_subscription BEFORE INSERT ON push_message FOR EACH ROW EXECUTE FUNCTION public.push_message_subscription();
