-- Batch Q: lab records. Per lab offering the teacher keeps a numbered list of experiments; each week, per lab batch, they mark
-- each student on an experiment for conduct, record and viva (halves allowed) or AB for absent. Maximum marks per part are
-- set per offering (lab_record_scheme); without a row the app uses an unconfirmed default the college has not yet confirmed.
CREATE TABLE lab_record_scheme (
  institution_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  conduct_max smallint NOT NULL CHECK (conduct_max BETWEEN 1 AND 100),
  record_max smallint NOT NULL CHECK (record_max BETWEEN 1 AND 100),
  viva_max smallint NOT NULL CHECK (viva_max BETWEEN 1 AND 100),
  updated_by text NOT NULL REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,offering_id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
CREATE TABLE lab_experiment (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  number smallint NOT NULL CHECK (number BETWEEN 1 AND 60),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,offering_id,number),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
CREATE TABLE lab_experiment_mark (
  institution_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  absent boolean NOT NULL DEFAULT false,
  conduct numeric(4,1) CHECK (conduct >= 0 AND conduct * 2 = trunc(conduct * 2)),
  record numeric(4,1) CHECK (record >= 0 AND record * 2 = trunc(record * 2)),
  viva numeric(4,1) CHECK (viva >= 0 AND viva * 2 = trunc(viva * 2)),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,experiment_id,student_id),
  FOREIGN KEY (institution_id,experiment_id) REFERENCES lab_experiment,
  CHECK (NOT absent OR (conduct IS NULL AND record IS NULL AND viva IS NULL)),
  CHECK (absent OR conduct IS NOT NULL OR record IS NOT NULL OR viva IS NOT NULL)
);
CREATE INDEX lab_experiment_mark_student ON lab_experiment_mark (institution_id,student_id);

GRANT SELECT, INSERT ON lab_record_scheme, lab_experiment, lab_experiment_mark TO nexus_app;
GRANT UPDATE (conduct_max,record_max,viva_max,updated_by,updated_at) ON lab_record_scheme TO nexus_app;
GRANT UPDATE (title) ON lab_experiment TO nexus_app;
GRANT UPDATE (absent,conduct,record,viva,recorded_by,recorded_at), DELETE ON lab_experiment_mark TO nexus_app;
