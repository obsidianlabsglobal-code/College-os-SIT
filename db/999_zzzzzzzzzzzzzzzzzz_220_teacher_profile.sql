-- A teacher's own profile (/teacher-profile, lib/faculty-profile.ts): what the college cannot work out by itself. One row a teacher keeps about
-- themselves, and one short list for papers, books, patents, consultancy, online courses, bridge courses and new teaching methods. A link is
-- kept, never a file. What College OS already knows is counted from its own records (lib/teaching-year.ts) and stored nowhere.
-- Read by the teacher, the head of a department they teach in or chose here, and the principal. Additive: the build before does not know them.
CREATE TABLE faculty_profile (
  institution_id uuid NOT NULL REFERENCES institution(id),
  account_id text NOT NULL REFERENCES "user"(id),
  designation text CHECK (length(btrim(designation)) BETWEEN 1 AND 120),
  department_id uuid,
  specialisation text CHECK (length(btrim(specialisation)) BETWEEN 1 AND 300),
  highest_qualification text CHECK (length(btrim(highest_qualification)) BETWEEN 1 AND 160),
  further_qualifications text CHECK (length(btrim(further_qualifications)) BETWEEN 1 AND 600),
  joined_on date,
  orcid text CHECK (orcid ~ '^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department(institution_id,id)
);
GRANT SELECT, INSERT ON faculty_profile TO nexus_app;
GRANT UPDATE (designation,department_id,specialisation,highest_qualification,further_qualifications,joined_on,orcid,revision,updated_at) ON faculty_profile TO nexus_app;

CREATE TABLE faculty_work_item (
  institution_id uuid NOT NULL REFERENCES institution(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user"(id),
  kind text NOT NULL CHECK (kind IN ('journal','conference','book','patent','consultancy','online_course','bridge_course','teaching_method')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  place text CHECK (length(btrim(place)) BETWEEN 1 AND 200),
  year smallint NOT NULL CHECK (year BETWEEN 1950 AND 2100),
  -- Which academic year it belongs to (from 1 June) follows the month; without a month it is counted in the academic year that starts in `year`.
  month smallint CHECK (month BETWEEN 1 AND 12),
  link text CHECK (length(link) <= 500 AND link ~ '^https://'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
-- The same thing once: a second press, or the same paper typed twice.
CREATE UNIQUE INDEX faculty_work_item_once ON faculty_work_item (institution_id,account_id,kind,year,lower(btrim(title)));
GRANT SELECT, INSERT, DELETE ON faculty_work_item TO nexus_app;
GRANT UPDATE (kind,title,place,year,month,link,revision,updated_at) ON faculty_work_item TO nexus_app;

INSERT INTO erasure_rule (table_name,key,how) VALUES ('faculty_profile','account_id','staff'),('faculty_work_item','account_id','staff');
