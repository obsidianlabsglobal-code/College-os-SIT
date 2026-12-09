-- A class whose teacher hasn't joined College OS yet. A college's official timetable names teachers who may not have an
-- account on the first day; the class still goes on the timetable, showing that teacher's name, so every student sees the
-- full week. Until the teacher joins and the office hands the classes over (lib/timetable-upload.ts handOverClasses),
-- faculty_id holds the account of the person who saved the timetable, only because the column can't be empty: such a class
-- is not that person's class, so it is left out of their own timetable, attendance work and teacher clash checks.
ALTER TABLE class_session ADD COLUMN teacher_pending text
  CHECK (teacher_pending IS NULL OR length(btrim(teacher_pending)) BETWEEN 1 AND 120);
GRANT UPDATE (teacher_pending) ON class_session TO nexus_app;
ALTER TABLE class_session DROP CONSTRAINT class_faculty_overlap,
  ADD CONSTRAINT class_faculty_overlap EXCLUDE USING gist (institution_id WITH =,faculty_id WITH =,slot WITH &&)
    WHERE (state IN ('published','conducted') AND teacher_pending IS NULL);
