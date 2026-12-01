-- AD-002 and AD-023: one email allowance for the whole deployment, matching a Resend account's free plan (100 a day and
-- 3,000 a month by default, set by env in lib/email/quota.ts). Resend counts its daily quota per UTC calendar day
-- (00:00 to 24:00 UTC), so a day here is a UTC date. Resend does not say when a free account's monthly quota resets, so a
-- month here is a UTC calendar month (see docs/AI_AND_MESSAGING_PROVIDERS.md).
-- The allowance is shared by every college on the server because the provider account is shared, so the rows carry no
-- institution: they hold counts only, never a recipient, a subject or a message.
CREATE TABLE mail_quota (
  period text NOT NULL CHECK (period IN ('day','month')),
  starts date NOT NULL,
  sign_in integer NOT NULL DEFAULT 0 CHECK (sign_in >= 0),
  staff integer NOT NULL DEFAULT 0 CHECK (staff >= 0),
  PRIMARY KEY (period,starts),
  CHECK (period='day' OR extract(day FROM starts)=1)
);
-- Read by the office page (counts) and the worker (how many staff emails fit now). Writes go only through the two functions.
GRANT SELECT ON mail_quota TO nexus_app, nexus_worker;

-- Take one email from today's and this month's allowance, atomically: both counter rows are locked (day first, then month,
-- always in that order) so two workers or sign-ins at once can never pass the cap. A staff email must leave p_reserve
-- emails of the day and of the month for sign-in codes; a sign-in code may use the whole cap. Returns whether it was
-- allowed, which limit refused it ('day' or 'month'), and the UTC day it was counted on (to give it back on that day).
CREATE FUNCTION public.mail_quota_take(p_kind text, p_daily integer, p_monthly integer, p_reserve integer)
RETURNS TABLE (allowed boolean, reason text, counted_on date) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  today date := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  month date := date_trunc('month', (clock_timestamp() AT TIME ZONE 'UTC'))::date;
  d mail_quota;
  m mail_quota;
  keep integer;
BEGIN
  IF p_kind NOT IN ('sign_in','staff') OR p_daily IS NULL OR p_monthly IS NULL OR p_reserve IS NULL
     OR p_daily < 1 OR p_monthly < 1 OR p_reserve < 0 THEN
    RAISE EXCEPTION 'invalid mail allowance' USING ERRCODE = '22023';
  END IF;
  INSERT INTO mail_quota (period,starts) VALUES ('day',today),('month',month) ON CONFLICT DO NOTHING;
  SELECT * INTO d FROM mail_quota q WHERE q.period='day' AND q.starts=today FOR UPDATE;
  SELECT * INTO m FROM mail_quota q WHERE q.period='month' AND q.starts=month FOR UPDATE;
  keep := CASE WHEN p_kind='staff' THEN p_reserve ELSE 0 END;
  IF d.sign_in + d.staff + 1 > p_daily - keep THEN RETURN QUERY SELECT false,'day'::text,today; RETURN; END IF;
  IF m.sign_in + m.staff + 1 > p_monthly - keep THEN RETURN QUERY SELECT false,'month'::text,today; RETURN; END IF;
  UPDATE mail_quota q SET sign_in=q.sign_in+(p_kind='sign_in')::int,staff=q.staff+(p_kind='staff')::int
    WHERE (q.period,q.starts) IN (('day',today),('month',month));
  RETURN QUERY SELECT true,NULL::text,today;
END $$;

-- Give one email back when the provider certainly did not take it (refused, not configured, or never called), on the day
-- and month it was counted. A timeout or network error keeps the count: the provider may have sent it.
CREATE FUNCTION public.mail_quota_give(p_kind text, p_day date) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE mail_quota q SET sign_in=greatest(q.sign_in-(p_kind='sign_in')::int,0),staff=greatest(q.staff-(p_kind='staff')::int,0)
  WHERE p_kind IN ('sign_in','staff') AND (q.period,q.starts) IN (('day',p_day),('month',date_trunc('month',p_day)::date));
$$;

-- The office's in-app notice when email reaches its limit: at most one per college per UTC day, to the college's current
-- office accounts, as kind 'mail_limit' (shown to the office only and never emailed, since the notification trigger in
-- db/665 emails only request, follow-up, escalation and case kinds). The audit event is metadata only; its actor is one of
-- the college's current office accounts because the limit is reached by the system, not by a person.
CREATE TABLE mail_limit_notice (
  institution_id uuid NOT NULL REFERENCES institution,
  day date NOT NULL,
  reason text NOT NULL CHECK (reason IN ('day','month')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,day)
);
GRANT SELECT ON mail_limit_notice TO nexus_app;

CREATE FUNCTION public.mail_limit_notify(p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  today date := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  college record;
  event bigint;
  sent integer := 0;
BEGIN
  IF p_reason NOT IN ('day','month') THEN RAISE EXCEPTION 'invalid reason' USING ERRCODE = '22023'; END IF;
  FOR college IN
    SELECT i.id,(SELECT m.account_id FROM membership m WHERE m.institution_id=i.id AND m.role='admin' AND m.ended_at IS NULL
                 ORDER BY m.account_id LIMIT 1) AS actor
    FROM institution i ORDER BY i.id
  LOOP
    CONTINUE WHEN college.actor IS NULL;
    INSERT INTO mail_limit_notice (institution_id,day,reason) VALUES (college.id,today,p_reason) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref)
      VALUES (college.id,college.actor,college.id,'email.limit_reached','system;limit='||p_reason) RETURNING id INTO event;
    INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
    SELECT DISTINCT college.id,m.account_id,event,'mail_limit',college.id,
      CASE p_reason WHEN 'day' THEN 'Email reached today''s limit. Staff emails wait until tomorrow; check Email and text alerts.'
        ELSE 'Email reached this month''s limit. Staff emails wait until next month; check Email and text alerts.' END
    FROM membership m WHERE m.institution_id=college.id AND m.role='admin' AND m.ended_at IS NULL
    ON CONFLICT DO NOTHING;
    sent := sent + 1;
  END LOOP;
  RETURN sent;
END $$;

REVOKE ALL ON FUNCTION public.mail_quota_take(text,integer,integer,integer), public.mail_quota_give(text,date), public.mail_limit_notify(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mail_quota_take(text,integer,integer,integer), public.mail_quota_give(text,date), public.mail_limit_notify(text)
  TO nexus_app, nexus_worker;
