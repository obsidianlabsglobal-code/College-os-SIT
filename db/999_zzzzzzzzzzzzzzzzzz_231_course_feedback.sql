-- Student feedback on a course (lib/course-feedback.ts, /feedback). Nothing exists until a head of department opens a round, so it is off.
--
-- What makes it anonymous:
--  * No row, log line or alert joins a student to an answer. While a round is open an answer stands under a code that the server works out from
--    its own secret key and the student's account. The database holds the code and never the account or the key, so it alone cannot say whose it is.
--    The same student always gets the same code: one answer each, and it can be changed.
--  * No times. Every save writes the class's answers again in a new, random order in one step, so neither the place of a row nor the
--    database's own row numbers tell who came first or last.
--  * The app's login cannot read this table at all, only the four functions below: save my own, read my own, which codes answered, how many.
--  * When the round closes, the answers become totals for each question and a shuffled list of lines, and the answers and codes are deleted. With
--    fewer than 8 answers only the number is kept. No page can show anything earlier than that, because there is nothing else to read.
CREATE TABLE course_feedback_round (
  institution_id uuid NOT NULL REFERENCES institution(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL,
  opens_on date NOT NULL,
  closes_on date NOT NULL,
  opened_by text NOT NULL REFERENCES "user"(id),
  cancelled_by text REFERENCES "user"(id),
  -- Which of the two alerts went out.
  told_open boolean NOT NULL DEFAULT false,
  told_last boolean NOT NULL DEFAULT false,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department(institution_id,id),
  CHECK (closes_on-opens_on BETWEEN 2 AND 30)
);
CREATE TABLE course_feedback_course (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  round_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  -- Students of the class: when it opened, or when it closed if there were more.
  asked integer NOT NULL CHECK (asked >= 0),
  -- Tells whether the server still has the key this round began with. With another key a student could answer twice.
  key_check text NOT NULL CHECK (key_check ~ '^[0-9a-f]{64}$'),
  cancelled boolean NOT NULL DEFAULT false,
  -- Empty until the round is closed and counted.
  answers integer CHECK (answers >= 0),
  -- The teacher's line back to the class.
  change_words text CHECK (length(btrim(change_words)) BETWEEN 1 AND 280),
  change_by text REFERENCES "user"(id),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,round_id,offering_id),
  FOREIGN KEY (institution_id,round_id) REFERENCES course_feedback_round(institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering(institution_id,id),
  CHECK ((change_words IS NULL) = (change_by IS NULL)),
  CHECK (change_words IS NULL OR answers >= 8)
);
-- One round at a time for a class and its course.
CREATE UNIQUE INDEX course_feedback_one_round ON course_feedback_course (institution_id,offering_id) WHERE answers IS NULL AND NOT cancelled;
-- Who taught the course when the round opened: they read the result, also after the term has ended; a teacher who comes later does not.
CREATE TABLE course_feedback_teacher (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  teacher_id text NOT NULL REFERENCES "user"(id),
  PRIMARY KEY (institution_id,course_id,teacher_id),
  FOREIGN KEY (institution_id,course_id) REFERENCES course_feedback_course(institution_id,id)
);
CREATE INDEX course_feedback_teacher_own ON course_feedback_teacher (institution_id,teacher_id);
-- Only while a round is open. a1 to a5: the choice (1 to 5) for each question.
CREATE TABLE course_feedback_answer (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[0-9a-f]{64}$'),
  a1 smallint NOT NULL CHECK (a1 BETWEEN 1 AND 5),
  a2 smallint NOT NULL CHECK (a2 BETWEEN 1 AND 5),
  a3 smallint NOT NULL CHECK (a3 BETWEEN 1 AND 5),
  a4 smallint NOT NULL CHECK (a4 BETWEEN 1 AND 5),
  a5 smallint NOT NULL CHECK (a5 BETWEEN 1 AND 5),
  words text CHECK (length(btrim(words)) BETWEEN 1 AND 200),
  PRIMARY KEY (institution_id,course_id,code),
  FOREIGN KEY (institution_id,course_id) REFERENCES course_feedback_course(institution_id,id)
);
CREATE TABLE course_feedback_tally (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  question smallint NOT NULL CHECK (question BETWEEN 1 AND 5),
  choice smallint NOT NULL CHECK (choice BETWEEN 1 AND 5),
  answers integer NOT NULL CHECK (answers >= 0),
  PRIMARY KEY (institution_id,course_id,question,choice),
  FOREIGN KEY (institution_id,course_id) REFERENCES course_feedback_course(institution_id,id)
);
-- The lines, in no order: the id is random and there is no time.
CREATE TABLE course_feedback_line (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL,
  words text NOT NULL CHECK (length(btrim(words)) BETWEEN 1 AND 200),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,course_id) REFERENCES course_feedback_course(institution_id,id)
);
CREATE INDEX course_feedback_line_course ON course_feedback_line (institution_id,course_id);

GRANT SELECT ON course_feedback_round, course_feedback_course, course_feedback_teacher, course_feedback_tally, course_feedback_line TO nexus_app;
GRANT INSERT (institution_id,id,department_id,opens_on,closes_on,opened_by) ON course_feedback_round TO nexus_app;
GRANT INSERT (institution_id,id,round_id,offering_id,asked,key_check) ON course_feedback_course TO nexus_app;
GRANT INSERT ON course_feedback_teacher TO nexus_app;
GRANT UPDATE (change_words,change_by) ON course_feedback_course TO nexus_app;
GRANT SELECT ON course_feedback_round, course_feedback_course TO nexus_worker;

-- Saves, changes or (p_answers NULL) takes back the answer under one code. False: the round is not open today. The caller has already
-- checked that the person is a student of the class, without locking a row of theirs: a lock would leave this step's number on it.
CREATE FUNCTION public.course_feedback_save(p_institution uuid, p_course uuid, p_code text, p_answers smallint[], p_words text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM course_feedback_course k JOIN course_feedback_round r ON (r.institution_id,r.id)=(k.institution_id,k.round_id) JOIN institution i ON i.id=k.institution_id
    WHERE k.institution_id=p_institution AND k.id=p_course AND NOT k.cancelled AND k.answers IS NULL
      AND (clock_timestamp() AT TIME ZONE i.timezone)::date BETWEEN r.opens_on AND r.closes_on FOR UPDATE OF k;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_answers IS NOT NULL AND (cardinality(p_answers) <> 5 OR array_position(p_answers,NULL) IS NOT NULL) THEN RAISE EXCEPTION 'five answers' USING ERRCODE='22023'; END IF;
  WITH old AS (DELETE FROM course_feedback_answer x WHERE x.institution_id=p_institution AND x.course_id=p_course RETURNING x.*),
    kept AS (SELECT o.code,o.a1,o.a2,o.a3,o.a4,o.a5,o.words FROM old o WHERE o.code<>p_code
      UNION ALL SELECT p_code,p_answers[1],p_answers[2],p_answers[3],p_answers[4],p_answers[5],nullif(btrim(p_words),'') WHERE p_answers IS NOT NULL)
  INSERT INTO course_feedback_answer (institution_id,course_id,code,a1,a2,a3,a4,a5,words)
    SELECT p_institution,p_course,n.code,n.a1,n.a2,n.a3,n.a4,n.a5,n.words FROM kept n ORDER BY random();
  RETURN true;
END $$;
-- The answer under one code, for the student who can make that code.
CREATE FUNCTION public.course_feedback_mine(p_institution uuid, p_course uuid, p_code text) RETURNS TABLE (answers smallint[], words text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT ARRAY[x.a1,x.a2,x.a3,x.a4,x.a5],x.words FROM course_feedback_answer x WHERE x.institution_id=p_institution AND x.course_id=p_course AND x.code=p_code
$$;
-- Which of these codes have answered: yes or no, for the student's own list and the reminder.
CREATE FUNCTION public.course_feedback_answered(p_institution uuid, p_codes text[]) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT x.code FROM course_feedback_answer x WHERE x.institution_id=p_institution AND x.code=ANY(p_codes) ORDER BY x.code
$$;
-- How many have answered so far, for the head.
CREATE FUNCTION public.course_feedback_count(p_institution uuid, p_course uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::int FROM course_feedback_answer x WHERE x.institution_id=p_institution AND x.course_id=p_course
$$;
-- Counts the rounds of all colleges whose last day is over, and deletes their answers. Safe to call at any time and by two at once.
CREATE FUNCTION public.course_feedback_close() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  k record;
  n integer;
  done integer := 0;
BEGIN
  FOR k IN SELECT c.institution_id,c.id,c.offering_id FROM course_feedback_course c JOIN course_feedback_round r ON (r.institution_id,r.id)=(c.institution_id,c.round_id) JOIN institution i ON i.id=c.institution_id
    WHERE c.answers IS NULL AND NOT c.cancelled AND r.closes_on<(clock_timestamp() AT TIME ZONE i.timezone)::date ORDER BY c.institution_id,c.id FOR UPDATE OF c SKIP LOCKED
  LOOP
    SELECT count(*) INTO n FROM course_feedback_answer x WHERE x.institution_id=k.institution_id AND x.course_id=k.id;
    IF n >= 8 THEN
      INSERT INTO course_feedback_tally (institution_id,course_id,question,choice,answers)
        SELECT k.institution_id,k.id,q,v,(SELECT count(*) FROM course_feedback_answer x WHERE x.institution_id=k.institution_id AND x.course_id=k.id AND (ARRAY[x.a1,x.a2,x.a3,x.a4,x.a5])[q]=v)
        FROM generate_series(1,5) q, generate_series(1,5) v;
      INSERT INTO course_feedback_line (institution_id,course_id,words)
        SELECT x.institution_id,x.course_id,x.words FROM course_feedback_answer x WHERE x.institution_id=k.institution_id AND x.course_id=k.id AND x.words IS NOT NULL ORDER BY random();
    END IF;
    DELETE FROM course_feedback_answer x WHERE x.institution_id=k.institution_id AND x.course_id=k.id;
    UPDATE course_feedback_course c SET answers=n,asked=greatest(c.asked,n,(SELECT count(*) FROM roster s JOIN membership m ON (m.institution_id,m.account_id,m.role)=(s.institution_id,s.account_id,s.role)
        WHERE s.institution_id=k.institution_id AND s.offering_id=k.offering_id AND s.role='student' AND s.ended_at IS NULL AND m.ended_at IS NULL))
      WHERE c.institution_id=k.institution_id AND c.id=k.id;
    done := done+1;
  END LOOP;
  RETURN done;
END $$;
-- Stops a round that is not over. What was answered is deleted unread. The caller has checked that it is the head's own round.
CREATE FUNCTION public.course_feedback_cancel(p_institution uuid, p_round uuid, p_by text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE course_feedback_round r SET cancelled_by=p_by FROM institution i WHERE r.institution_id=p_institution AND r.id=p_round AND i.id=r.institution_id AND r.cancelled_by IS NULL
    AND r.closes_on>=(clock_timestamp() AT TIME ZONE i.timezone)::date;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE course_feedback_course k SET cancelled=true WHERE k.institution_id=p_institution AND k.round_id=p_round;
  DELETE FROM course_feedback_answer x USING course_feedback_course k WHERE k.institution_id=p_institution AND k.round_id=p_round AND (x.institution_id,x.course_id)=(k.institution_id,k.id);
  RETURN true;
END $$;
-- One of the two alerts of a round ('open' or 'last') to these students, once. It names no course and no answer.
CREATE FUNCTION public.course_feedback_tell(p_institution uuid, p_round uuid, p_stage text, p_students text[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
  event bigint;
  n integer;
BEGIN
  SELECT x.opened_by,x.told_open,x.told_last,x.closes_on,x.closes_on-(clock_timestamp() AT TIME ZONE i.timezone)::date AS left INTO r
    FROM course_feedback_round x JOIN institution i ON i.id=x.institution_id WHERE x.institution_id=p_institution AND x.id=p_round AND x.cancelled_by IS NULL FOR UPDATE OF x;
  IF NOT FOUND OR p_stage NOT IN ('open','last') OR r.left<0 OR (p_stage='open' AND r.told_open) OR (p_stage='last' AND r.told_last) THEN RETURN 0; END IF;
  UPDATE course_feedback_round x SET told_open=true,told_last=x.told_last OR p_stage='last' WHERE x.institution_id=p_institution AND x.id=p_round;
  INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) VALUES (p_institution,r.opened_by,p_round,'course_feedback.'||CASE p_stage WHEN 'open' THEN 'announced' ELSE 'reminded' END,'system') RETURNING id INTO event;
  INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
    SELECT p_institution,m.account_id,event,'feedback',p_round,CASE p_stage WHEN 'open' THEN 'How are your courses going? Answer without your name by '||to_char(r.closes_on,'FMDD Mon')
        ELSE 'Course feedback closes '||CASE r.left WHEN 0 THEN 'today' ELSE 'tomorrow' END||'. A course still waits for your answer' END
      FROM membership m WHERE m.institution_id=p_institution AND m.account_id=ANY(p_students) AND m.role='student' AND m.ended_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM account_preference p WHERE p.institution_id=m.institution_id AND p.account_id=m.account_id AND 'feedback'=ANY(p.muted_kinds))
    ORDER BY m.account_id ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.course_feedback_save(uuid,uuid,text,smallint[],text), public.course_feedback_mine(uuid,uuid,text), public.course_feedback_answered(uuid,text[]),
  public.course_feedback_count(uuid,uuid), public.course_feedback_close(), public.course_feedback_cancel(uuid,uuid,text), public.course_feedback_tell(uuid,uuid,text,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.course_feedback_save(uuid,uuid,text,smallint[],text), public.course_feedback_mine(uuid,uuid,text), public.course_feedback_answered(uuid,text[]),
  public.course_feedback_count(uuid,uuid), public.course_feedback_close(), public.course_feedback_cancel(uuid,uuid,text), public.course_feedback_tell(uuid,uuid,text,text[]) TO nexus_app;
GRANT EXECUTE ON FUNCTION public.course_feedback_answered(uuid,text[]), public.course_feedback_close(), public.course_feedback_tell(uuid,uuid,text,text[]) TO nexus_worker;

-- A student can switch these alerts off like the others.
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_kinds_check,
  ADD CONSTRAINT account_preference_muted_kinds_check CHECK (muted_kinds <@ ARRAY['assignment','reminder','result','class','correction','case',
    'attendance','request','followup','escalation','sport','partnership','meeting','attendance_shortage','attendance_digest','fee','library_hold','loan_due','feedback']);

-- Counting and both alerts, every hour. The first run is the next night's, by when the new version is live (the previous one does not know this job).
INSERT INTO worker_schedule (key,title,every,next_run_at) VALUES ('course-feedback','Course feedback: alerts, and counting what has closed','1 hour',
  (date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC'-interval '21 hours')+interval '1 day 21 hours') AT TIME ZONE 'UTC');

-- Deleting one's data (185). Nobody, the database owner included, can find a student in the last three: nothing in them names anyone.
INSERT INTO erasure_rule (table_name,key,how) VALUES ('course_feedback_round','opened_by','staff'),('course_feedback_round','cancelled_by','staff'),('course_feedback_course','change_by','staff'),
  ('course_feedback_teacher','teacher_id','staff'),('course_feedback_answer','-','none'),('course_feedback_tally','-','none'),('course_feedback_line','-','none');
