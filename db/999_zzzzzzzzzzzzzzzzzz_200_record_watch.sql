-- 1. A person may switch phone alerts for college notices off. They still see every notice, and its alert, in the app. Additive: the previous
--    build never writes 'notice' here and reads the list as it is.
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_push_kinds_check;
ALTER TABLE account_preference ADD CONSTRAINT account_preference_muted_push_kinds_check
  CHECK (muted_push_kinds <@ ARRAY['bus','transport','fee','library_hold','loan_due','class','reminder','notice']);

-- 2. An alert when somebody opens far more different people's private records than their role usually does (lib/record-access.ts).
--    alone: the opening was of one person, not a page or a file that lists many. Only these are counted.
ALTER TABLE record_access ADD COLUMN alone boolean NOT NULL DEFAULT false;
CREATE INDEX record_access_reader ON record_access (institution_id,reader_id,opened_at DESC) WHERE alone;
CREATE TABLE record_watch (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  reader_id text NOT NULL REFERENCES "user" ON DELETE CASCADE,
  reader_role text NOT NULL CHECK (reader_role IN ('student','faculty','hod','admin','principal','transport','driver','guardian')),
  -- The college's own day: one alert for each person and day.
  day date NOT NULL,
  -- How many different people, in the hour and in the 24 hours before the alert.
  hour_people integer NOT NULL CHECK (hour_people >= 0),
  day_people integer NOT NULL CHECK (day_people >= hour_people),
  noticed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,reader_id,day)
);
CREATE INDEX record_watch_age ON record_watch (noticed_at);
GRANT SELECT, INSERT ON record_watch TO nexus_app;
GRANT SELECT, DELETE ON record_watch TO nexus_worker;
INSERT INTO erasure_rule (position,table_name,key,how,part,condition,change)
  SELECT max(position)+1,'record_watch','reader_id','keep','trace','t.institution_id=$1 AND t.reader_id=$2',NULL FROM erasure_rule;

-- 3. A person may take back an agreed request to delete everything until the second person has pressed Delete. The row of the first check is
--    locked first, exactly as carry_out_erasure does, so one of the two happens and never both.
CREATE FUNCTION public.take_back_erasure(p_institution uuid,p_request uuid,p_account text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM erasure e WHERE e.institution_id=p_institution AND e.request_id=p_request FOR UPDATE;
  PERFORM 1 FROM deletion_request r WHERE r.institution_id=p_institution AND r.id=p_request AND r.account_id=p_account FOR UPDATE;
  UPDATE deletion_request r SET state='withdrawn',closed_at=clock_timestamp(),answer=NULL,answered_by=NULL
    WHERE r.institution_id=p_institution AND r.id=p_request AND r.account_id=p_account AND (r.state='open' OR r.state='agreed' AND r.what='everything')
      AND NOT EXISTS (SELECT 1 FROM erasure e WHERE e.institution_id=p_institution AND e.request_id=p_request AND e.done_at IS NOT NULL);
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM erasure WHERE institution_id=p_institution AND request_id=p_request AND done_at IS NULL;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.take_back_erasure(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.take_back_erasure(uuid,uuid,text) TO nexus_app;
