-- AD-014 / AGST-010: an optional minimum marks percentage on an office-posted scholarship scheme. NEXUS checks it only against
-- the student's own published assignment results on the courses they are enrolled on now (lib/published-marks.ts): the sum of
-- the latest published marks divided by the sum of those assignments' maximum marks. Unpublished marks never count. Income,
-- category and residence are not stored here and stay outside NEXUS.
ALTER TABLE scholarship_scheme
  ADD COLUMN min_marks_percent smallint CHECK (min_marks_percent IS NULL OR min_marks_percent BETWEEN 1 AND 100);
-- The table-level INSERT grant to nexus_app (db/116) already covers the new column; the value is fixed once posted.
