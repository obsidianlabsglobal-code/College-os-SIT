-- AGST-005: the office records each course's credits and prerequisite courses in the catalog, so course discovery can
-- show them. Prerequisites stay inside one institution and a course cannot require itself.
ALTER TABLE course ADD COLUMN credits numeric(3,1) CHECK (credits IS NULL OR (credits > 0 AND credits <= 40));
CREATE TABLE course_prerequisite (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  prerequisite_id uuid NOT NULL,
  PRIMARY KEY (institution_id,course_id,prerequisite_id),
  FOREIGN KEY (institution_id,course_id) REFERENCES course,
  FOREIGN KEY (institution_id,prerequisite_id) REFERENCES course,
  CHECK (course_id <> prerequisite_id)
);
GRANT SELECT, INSERT, DELETE ON course_prerequisite TO nexus_app;
GRANT UPDATE (credits) ON course TO nexus_app;
