-- SL-003: cultural productions. A current lead or officer of an active "Cultural and creative" club records a production
-- (title, venue, performance time), its rehearsal schedule and the parts it needs (cast or crew, with a number of places).
-- Current students find upcoming productions and their rehearsals and ask for a part; an officer of the club accepts or
-- declines each request, never their own, and accepts only while places are left. Every key is tenant-scoped.
CREATE TABLE cultural_production (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 1500),
  venue text NOT NULL CHECK (length(btrim(venue)) BETWEEN 1 AND 200),
  performs_at timestamptz NOT NULL,
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,club_id) REFERENCES club
);
CREATE UNIQUE INDEX cultural_production_once ON cultural_production (institution_id,club_id,lower(btrim(title)),performs_at);
CREATE INDEX cultural_production_upcoming ON cultural_production (institution_id,performs_at);

CREATE TABLE cultural_rehearsal (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  production_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  location text NOT NULL CHECK (length(btrim(location)) BETWEEN 1 AND 200),
  added_by text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,production_id) REFERENCES cultural_production,
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '12 hours')
);
CREATE INDEX cultural_rehearsal_production ON cultural_rehearsal (institution_id,production_id,starts_at);

CREATE TABLE cultural_role (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  production_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cast','crew')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  places integer NOT NULL CHECK (places BETWEEN 1 AND 200),
  added_by text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,production_id) REFERENCES cultural_production
);
CREATE UNIQUE INDEX cultural_role_name ON cultural_role (institution_id,production_id,lower(btrim(name)));

CREATE TABLE cultural_role_request (
  institution_id uuid NOT NULL,
  role_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','accepted','declined')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,role_id,student_id),
  FOREIGN KEY (institution_id,role_id) REFERENCES cultural_role,
  CHECK ((state='requested') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)),
  CHECK (state<>'declined' OR reason IS NOT NULL),
  CHECK (decided_by IS NULL OR decided_by<>student_id)
);
CREATE INDEX cultural_role_request_student ON cultural_role_request (institution_id,student_id);

GRANT SELECT, INSERT ON cultural_production, cultural_rehearsal, cultural_role, cultural_role_request TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,reason) ON cultural_role_request TO nexus_app;
