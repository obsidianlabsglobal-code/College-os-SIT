-- One teacher's year (lib/appraisal.ts, /appraisal): what they did from 1 June to 31 May, in numbers College OS already holds and in their own words, and
-- their targets for the next two years. The teacher writes it, the head of a department they teach in reads it, the principal closes it.
-- It is off for every college until its principal turns it on. The app's admin role reads none of this. Additive: the previous build does not know the tables.
CREATE TABLE teacher_year_setting (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  is_on boolean NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  changed_by text NOT NULL REFERENCES "user",
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE teacher_year (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  teacher_id text NOT NULL REFERENCES "user",
  -- The year it starts: 2026 is 1 June 2026 to 31 May 2027.
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','sent','with_principal','accepted')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  -- What the teacher writes: words {teaching,research,service}, notes {number: {text,wrong}}, targets [{id,kind,title,number,year,from}], results {target: {done,note}}.
  words jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(words)='object' AND length(words::text) <= 20000),
  notes jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(notes)='object' AND length(notes::text) <= 20000),
  targets jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(targets)='array' AND length(targets::text) <= 20000),
  results jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(results)='object' AND length(results::text) <= 40000),
  -- The numbers and last year's targets as they stood when it was sent, and the day they stand for. Never read again from the records after that.
  kept jsonb,
  as_on date,
  sent_at timestamptz,
  head_by text REFERENCES "user",
  head_at timestamptz,
  principal_by text REFERENCES "user",
  principal_at timestamptz,
  -- The last time it came back, with the reader's comment.
  returned_by text REFERENCES "user",
  returned_at timestamptz,
  comment text CHECK (length(btrim(comment)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,teacher_id,year),
  CHECK ((state='draft') = (kept IS NULL) AND (kept IS NULL) = (as_on IS NULL) AND (kept IS NULL) = (sent_at IS NULL)),
  CHECK ((head_by IS NULL) = (head_at IS NULL) AND (head_by IS NULL OR state IN ('with_principal','accepted'))),
  CHECK ((principal_by IS NULL) = (principal_at IS NULL) AND (principal_by IS NOT NULL) = (state='accepted')),
  CHECK ((returned_by IS NULL) = (returned_at IS NULL) AND (returned_by IS NULL) = (comment IS NULL)),
  -- Nobody signs their own, whatever the app does.
  CHECK (head_by <> teacher_id), CHECK (principal_by <> teacher_id), CHECK (returned_by <> teacher_id)
);
CREATE INDEX teacher_year_waiting ON teacher_year (institution_id,state) WHERE state IN ('sent','with_principal');
GRANT SELECT, INSERT ON teacher_year, teacher_year_setting TO nexus_app;
GRANT UPDATE (is_on,revision,changed_by,changed_at) ON teacher_year_setting TO nexus_app;
GRANT UPDATE (state,revision,words,notes,targets,results,kept,as_on,sent_at,head_by,head_at,principal_by,principal_at,returned_by,returned_at,comment,updated_at) ON teacher_year TO nexus_app;

-- Who opened a teacher's year is written down like every other personal record; the teacher sees it on the page itself.
ALTER TABLE record_access DROP CONSTRAINT record_access_what_check;
ALTER TABLE record_access ADD CONSTRAINT record_access_what_check
  CHECK (what IN ('details','list','marks','attendance','fees','case','support','mentoring','file','application','appraisal'));

INSERT INTO erasure_rule (table_name,key,how) VALUES ('teacher_year_setting','changed_by','staff'),('teacher_year','teacher_id','staff'),('teacher_year','head_by','staff'),
  ('teacher_year','principal_by','staff'),('teacher_year','returned_by','staff');
