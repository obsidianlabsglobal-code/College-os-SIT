-- CR-013: private editable résumé; generated portfolio content remains a separate starter.
CREATE TABLE resume_draft (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 12000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,student_id),
  UNIQUE (institution_id,id)
);
GRANT SELECT, INSERT ON resume_draft TO nexus_app;
GRANT UPDATE (body,revision,updated_at) ON resume_draft TO nexus_app;
