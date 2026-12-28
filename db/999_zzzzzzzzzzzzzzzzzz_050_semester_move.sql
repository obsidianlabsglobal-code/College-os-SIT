-- Moving a class from one semester to the next (lane "semester"). Additive: no old row or id changes, and the build that is live
-- today keeps working, because "the newest term of a class" stays the newest academic_term it has a subject in.

-- The first day of a term, next to ends_on (db/977). Null for every term made before this.
ALTER TABLE academic_term ADD COLUMN starts_on date;
GRANT UPDATE (starts_on) ON academic_term TO nexus_app;

-- One class moved from one term to another. The last day of the old term and the first day of the new one are kept per class,
-- because classes that share a term do not have to stop on the same day (3rd and 5th semester, for example).
CREATE TABLE semester_move (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL,
  from_term_id uuid NOT NULL,
  to_term_id uuid NOT NULL,
  last_day date NOT NULL,
  first_day date NOT NULL,
  from_semester smallint CHECK (from_semester BETWEEN 1 AND 9),
  to_semester smallint,
  retired uuid[] NOT NULL DEFAULT '{}',    -- old subjects retired as part of the move
  cancelled uuid[] NOT NULL DEFAULT '{}',  -- old classes after the last day, cancelled by the move
  moved_by text NOT NULL REFERENCES "user",
  moved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_by text REFERENCES "user",
  undone_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,section_id) REFERENCES section,
  FOREIGN KEY (institution_id,from_term_id) REFERENCES academic_term,
  FOREIGN KEY (institution_id,to_term_id) REFERENCES academic_term,
  CHECK (from_term_id <> to_term_id),
  CHECK (first_day > last_day),
  CHECK ((from_semester IS NULL AND to_semester IS NULL) OR to_semester = from_semester + 1),
  CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
-- A class leaves a term once and enters a term once (an undone move does not count): two presses can never both succeed.
CREATE UNIQUE INDEX semester_move_out ON semester_move (institution_id,section_id,from_term_id) WHERE undone_at IS NULL;
CREATE UNIQUE INDEX semester_move_in ON semester_move (institution_id,section_id,to_term_id) WHERE undone_at IS NULL;
GRANT SELECT, INSERT ON semester_move TO nexus_app;
GRANT UPDATE (cancelled,undone_by,undone_at) ON semester_move TO nexus_app;

-- What the office decided for each student of the class, and the semester on their profile before the move.
CREATE TABLE semester_move_student (
  institution_id uuid NOT NULL,
  move_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  outcome text NOT NULL CHECK (outcome IN ('moved','left_out')),
  reason text CHECK (reason IN ('left','detained','other')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 200),
  semester_before smallint,
  semester_after smallint,  -- null: the profile was not changed
  changed_by text NOT NULL REFERENCES "user",
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,move_id,student_id),
  FOREIGN KEY (institution_id,move_id) REFERENCES semester_move,
  CHECK ((outcome = 'left_out') = (reason IS NOT NULL)),
  CHECK (reason IS DISTINCT FROM 'other' OR note IS NOT NULL)
);
CREATE INDEX semester_move_student_person ON semester_move_student (institution_id,student_id);
GRANT SELECT, INSERT ON semester_move_student TO nexus_app;
GRANT UPDATE (outcome,reason,note,semester_before,semester_after,changed_by,changed_at) ON semester_move_student TO nexus_app;

-- Where each subject of a class stands today (college date):
--   current  the class studies it now; also every subject of a class that was never moved
--   next     it belongs to a semester that has not started
--   earlier  the class has moved on and the new semester has started; its records stay open
-- last_day and first_day are the class's own dates from its move (null when it was not moved out of, or into, that term).
CREATE VIEW offering_semester AS
  SELECT o.institution_id,o.id AS offering_id,o.section_id,o.term_id,inn.first_day,gone.last_day,gone.first_day AS next_first_day,
    CASE WHEN gone.first_day <= (now() AT TIME ZONE i.timezone)::date THEN 'earlier'
      WHEN inn.first_day > (now() AT TIME ZONE i.timezone)::date THEN 'next' ELSE 'current' END AS phase
  FROM offering o JOIN institution i ON i.id=o.institution_id
  LEFT JOIN semester_move gone ON (gone.institution_id,gone.section_id,gone.from_term_id)=(o.institution_id,o.section_id,o.term_id) AND gone.undone_at IS NULL
  LEFT JOIN semester_move inn ON (inn.institution_id,inn.section_id,inn.to_term_id)=(o.institution_id,o.section_id,o.term_id) AND inn.undone_at IS NULL;
GRANT SELECT ON offering_semester TO nexus_app, nexus_worker;

-- Undo. What has been recorded on the subjects a move created, table by table, read from the foreign keys themselves so that a
-- table added later counts too. The class list (roster) is not a record: the move filled it.
CREATE FUNCTION public.semester_move_records(p_institution uuid, p_move uuid) RETURNS TABLE (source text, records bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k record; n bigint;
BEGIN
  FOR k IN SELECT DISTINCT c.conrelid::regclass::text AS rel,
      (SELECT quote_ident(a.attname) FROM pg_attribute a WHERE a.attrelid=c.conrelid AND a.attnum=c.conkey[array_position(c.confkey,i.attnum)]) AS col
    FROM pg_constraint c JOIN pg_attribute i ON i.attrelid=c.confrelid AND i.attname='id'
    WHERE c.contype='f' AND c.confrelid='public.offering'::regclass AND c.conrelid<>'public.roster'::regclass
  LOOP
    EXECUTE format('SELECT count(*) FROM %s x JOIN public.offering o ON o.institution_id=x.institution_id AND o.id=x.%s
      JOIN public.semester_move m ON m.institution_id=o.institution_id AND m.section_id=o.section_id AND m.to_term_id=o.term_id
      WHERE m.institution_id=$1 AND m.id=$2 AND m.undone_at IS NULL', k.rel, k.col) INTO n USING p_institution, p_move;
    IF n > 0 THEN source := k.rel; records := n; RETURN NEXT; END IF;
  END LOOP;
END $$;
-- Removes the empty subjects a move created and their class lists. The app role cannot delete a subject or a class list in any
-- other way; this refuses when anything at all was recorded on one of them.
CREATE FUNCTION public.semester_move_remove(p_institution uuid, p_move uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE gone uuid[]; n integer;
BEGIN
  SELECT coalesce(array_agg(o.id),'{}') INTO gone FROM offering o JOIN semester_move m ON m.institution_id=o.institution_id AND m.section_id=o.section_id
    AND m.to_term_id=o.term_id WHERE m.institution_id=p_institution AND m.id=p_move AND m.undone_at IS NULL;
  PERFORM 1 FROM offering WHERE institution_id=p_institution AND id=ANY(gone) FOR UPDATE;  -- nothing new can be recorded from here on
  IF EXISTS (SELECT 1 FROM semester_move_records(p_institution,p_move)) THEN RAISE EXCEPTION 'records exist' USING ERRCODE='23503'; END IF;
  DELETE FROM roster WHERE institution_id=p_institution AND offering_id=ANY(gone);
  DELETE FROM offering WHERE institution_id=p_institution AND id=ANY(gone);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.semester_move_records(uuid,uuid), public.semester_move_remove(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.semester_move_records(uuid,uuid), public.semester_move_remove(uuid,uuid) TO nexus_app;
