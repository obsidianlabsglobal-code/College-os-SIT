-- SA-009: a section is split into numbered lab batches. A class can be scheduled for one batch; batches of a
-- section may run at the same time, but a whole-section class still excludes every batch class of that section.
CREATE TABLE lab_batch (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL,
  number smallint NOT NULL CHECK (number BETWEEN 1 AND 9),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  created_by text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,section_id,id),
  UNIQUE (institution_id,section_id,id,number),
  UNIQUE (institution_id,section_id,number),
  UNIQUE (institution_id,section_id,name),
  FOREIGN KEY (institution_id,section_id) REFERENCES section
);
CREATE TABLE lab_batch_member (
  institution_id uuid NOT NULL,
  section_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  batch_id uuid NOT NULL,
  assigned_by text NOT NULL REFERENCES "user",
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,section_id,student_id),
  FOREIGN KEY (institution_id,section_id,batch_id) REFERENCES lab_batch (institution_id,section_id,id)
);
CREATE INDEX lab_batch_member_batch ON lab_batch_member (institution_id,batch_id);

ALTER TABLE class_session ADD COLUMN batch_id uuid, ADD COLUMN batch_number smallint,
  ADD CONSTRAINT class_session_batch CHECK ((batch_id IS NULL) = (batch_number IS NULL)),
  ADD CONSTRAINT class_session_batch_section FOREIGN KEY (institution_id,section_id,batch_id,batch_number)
    REFERENCES lab_batch (institution_id,section_id,id,number),
  ADD COLUMN section_span int4range GENERATED ALWAYS AS
    (CASE WHEN batch_number IS NULL THEN int4range(0,10) ELSE int4range(batch_number,batch_number+1) END) STORED;
ALTER TABLE class_session DROP CONSTRAINT class_section_overlap,
  ADD CONSTRAINT class_section_overlap EXCLUDE USING gist (institution_id WITH =,section_id WITH =,section_span WITH &&,slot WITH &&)
    WHERE (state IN ('published','conducted'));

GRANT SELECT, INSERT ON lab_batch, lab_batch_member TO nexus_app;
GRANT UPDATE (batch_id,assigned_by,assigned_at), DELETE ON lab_batch_member TO nexus_app;
GRANT SELECT ON lab_batch_member TO nexus_worker; -- class-change notifications reach only the batch's students
