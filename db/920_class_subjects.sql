-- Real subjects per class (live pilot, batch A).
-- 1. Terms get a creation time, so "the newest term" follows the order terms were added instead of random UUID order.
--    Rows that already exist get the migration time; with one term per college today, ties are broken by id.
ALTER TABLE academic_term ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();

-- 2. A subject (course) may carry a short code such as "EE51". Optional; letters, digits, space, dot, slash and dash.
ALTER TABLE course ADD COLUMN code text CHECK (code IS NULL OR code ~ '^[A-Za-z0-9][A-Za-z0-9 ./-]{0,15}$');

-- 3. A class's subject (offering) can be retired: it stops getting new students and teachers and leaves the subject
--    lists and the attendance picker, while its rosters, classes, attendance and marks stay readable. Nothing is deleted.
ALTER TABLE offering ADD COLUMN retired_at timestamptz, ADD COLUMN retired_by text REFERENCES "user"(id),
  ADD CONSTRAINT offering_retired_by CHECK ((retired_at IS NULL) = (retired_by IS NULL));

-- 4. Assignment author: a draft is private to the teacher who wrote it until it is published. Older rows have no author
--    and stay shared with every teacher of the offering, as before.
ALTER TABLE assignment ADD COLUMN author_id text REFERENCES "user"(id);

-- 5. "Record attendance for a class you held" (lib/quick-attendance.ts) only clashes with the teacher's own classes.
--    Two teachers of one section may each record a class they held at the same time (different subjects, lab batches
--    or a combined class), so those after-the-fact records no longer take part in the section and room clash rules.
--    Scheduled timetable classes keep both rules unchanged.
ALTER TABLE class_session ADD COLUMN recorded_after boolean NOT NULL DEFAULT false;
UPDATE class_session c SET recorded_after = true WHERE EXISTS (SELECT 1 FROM audit_event a
  WHERE a.institution_id = c.institution_id AND a.entity_id = c.id AND a.action = 'class.recorded_after');
ALTER TABLE class_session DROP CONSTRAINT class_section_overlap,
  ADD CONSTRAINT class_section_overlap EXCLUDE USING gist (institution_id WITH =,section_id WITH =,section_span WITH &&,slot WITH &&)
    WHERE (state IN ('published','conducted') AND NOT recorded_after),
  DROP CONSTRAINT class_room_overlap,
  ADD CONSTRAINT class_room_overlap EXCLUDE USING gist (institution_id WITH =,room_id WITH =,slot WITH &&)
    WHERE (state IN ('published','conducted') AND NOT recorded_after);

GRANT UPDATE (code) ON course TO nexus_app;
GRANT UPDATE (retired_at,retired_by) ON offering TO nexus_app;
