CREATE TABLE mentor_listing (
  institution_id uuid NOT NULL REFERENCES institution,
  faculty_id text NOT NULL REFERENCES "user",
  expertise text NOT NULL CHECK (length(btrim(expertise)) BETWEEN 1 AND 240),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  state text NOT NULL CHECK (state IN ('pending','published','withdrawn')),
  PRIMARY KEY (institution_id,faculty_id)
);

CREATE TABLE mentor_contact_request (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  faculty_id text NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  message text NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 500),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','accepted','declined')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,faculty_id) REFERENCES mentor_listing,
  CHECK (faculty_id <> student_id)
);

CREATE UNIQUE INDEX mentor_contact_pending ON mentor_contact_request(institution_id,faculty_id,student_id) WHERE state='pending';
CREATE INDEX mentor_contact_student ON mentor_contact_request(institution_id,student_id,created_at DESC);
CREATE INDEX mentor_contact_faculty ON mentor_contact_request(institution_id,faculty_id,created_at DESC);
GRANT SELECT, INSERT ON mentor_listing,mentor_contact_request TO nexus_app;
GRANT UPDATE (expertise,state,revision) ON mentor_listing TO nexus_app;
GRANT UPDATE (state) ON mentor_contact_request TO nexus_app;
