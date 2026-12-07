-- Anti-ragging (batch P). The office or the principal names an anti-ragging committee from current staff. Any current
-- member may report ragging, by name or anonymously; the committee reads reports, adds notes and closes them with an outcome.
--
-- Reporter identity is sealed: ragging_reporter holds who filed each report and the app role may only INSERT into it, never
-- read it. Two definer functions are the only ways back: a reporter lists their own reports, and a current principal reveals
-- an anonymous reporter with a recorded reason (an audit event is written in the same statement). Committee queries cannot
-- join it. A named report also carries the reporter on ragging_report.named_reporter_id, which the committee can read.
CREATE TABLE ragging_committee_member (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  added_by text NOT NULL REFERENCES "user",
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_by text REFERENCES "user",
  ended_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((ended_by IS NULL) = (ended_at IS NULL))
);
CREATE UNIQUE INDEX ragging_committee_current ON ragging_committee_member (institution_id,account_id) WHERE ended_at IS NULL;

CREATE TABLE ragging_report (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  anonymous boolean NOT NULL,
  named_reporter_id text REFERENCES "user",
  what_happened text NOT NULL CHECK (length(btrim(what_happened)) BETWEEN 1 AND 4000),
  where_when text CHECK (where_when IS NULL OR length(btrim(where_when)) BETWEEN 1 AND 300),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','in_review','closed')),
  outcome text CHECK (outcome IS NULL OR length(btrim(outcome)) BETWEEN 1 AND 1000),
  closed_by text REFERENCES "user",
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  CHECK (anonymous = (named_reporter_id IS NULL)),
  CHECK ((state = 'closed') = (outcome IS NOT NULL AND closed_by IS NOT NULL AND closed_at IS NOT NULL))
);
CREATE INDEX ragging_report_queue ON ragging_report (institution_id,state,created_at);

CREATE TABLE ragging_reporter (
  institution_id uuid NOT NULL,
  report_id uuid NOT NULL,
  reporter_id text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,report_id),
  FOREIGN KEY (institution_id,report_id) REFERENCES ragging_report
);
CREATE INDEX ragging_reporter_account ON ragging_reporter (institution_id,reporter_id);

CREATE TABLE ragging_note (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,report_id) REFERENCES ragging_report
);

-- Each reveal of an anonymous reporter: who revealed it, when and why. The identity itself is not copied here.
CREATE TABLE ragging_reveal (
  institution_id uuid NOT NULL,
  report_id uuid NOT NULL,
  revealed_by text NOT NULL REFERENCES "user",
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  revealed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,report_id,revealed_at),
  FOREIGN KEY (institution_id,report_id) REFERENCES ragging_report
);

-- Per-student anti-ragging undertaking: a status the office records (no document is uploaded). No row means not submitted.
CREATE TABLE ragging_undertaking (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  submitted_on date,
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,student_id)
);

-- A reporter's own reports. The caller passes the signed-in account; it returns report ids only.
CREATE FUNCTION public.ragging_own_reports(p_institution uuid, p_account text) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.report_id FROM ragging_reporter r
  WHERE r.institution_id=p_institution AND r.reporter_id=p_account
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=p_account AND m.ended_at IS NULL)
$$;

-- A current principal reveals who filed an anonymous report. Returns the reporter's account id, or NULL when the caller is
-- not a current principal or the report is not an anonymous report of this college. Records the reveal and its audit event.
CREATE FUNCTION public.ragging_reveal_reporter(p_institution uuid, p_report uuid, p_principal text, p_reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE reporter text;
BEGIN
  PERFORM 1 FROM membership WHERE institution_id=p_institution AND account_id=p_principal AND role='principal' AND ended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT r.reporter_id INTO reporter FROM ragging_report k JOIN ragging_reporter r ON (r.institution_id,r.report_id)=(k.institution_id,k.id)
    WHERE k.institution_id=p_institution AND k.id=p_report AND k.anonymous;
  IF reporter IS NULL THEN RETURN NULL; END IF;
  INSERT INTO ragging_reveal (institution_id,report_id,revealed_by,reason) VALUES (p_institution,p_report,p_principal,btrim(p_reason));
  INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES (p_institution,p_principal,p_report,'ragging.identity_revealed');
  RETURN reporter;
END $$;

-- Reporters a current principal has already revealed, for that principal's view.
CREATE FUNCTION public.ragging_revealed_reporters(p_institution uuid, p_principal text) RETURNS TABLE (report_id uuid, reporter_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT r.report_id,r.reporter_id FROM ragging_reporter r
  JOIN ragging_reveal v ON (v.institution_id,v.report_id)=(r.institution_id,r.report_id)
  WHERE r.institution_id=p_institution
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=p_principal AND m.role='principal' AND m.ended_at IS NULL)
$$;

REVOKE ALL ON ragging_reporter FROM PUBLIC;
GRANT INSERT ON ragging_reporter TO nexus_app;
GRANT SELECT, INSERT ON ragging_committee_member, ragging_report, ragging_note, ragging_reveal, ragging_undertaking TO nexus_app;
GRANT UPDATE (ended_by,ended_at) ON ragging_committee_member TO nexus_app;
GRANT UPDATE (state,outcome,closed_by,closed_at) ON ragging_report TO nexus_app;
GRANT UPDATE (submitted_on,recorded_by,recorded_at) ON ragging_undertaking TO nexus_app;
REVOKE ALL ON FUNCTION public.ragging_own_reports(uuid,text), public.ragging_reveal_reporter(uuid,uuid,text,text),
  public.ragging_revealed_reporters(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ragging_own_reports(uuid,text), public.ragging_reveal_reporter(uuid,uuid,text,text),
  public.ragging_revealed_reporters(uuid,text) TO nexus_app;
