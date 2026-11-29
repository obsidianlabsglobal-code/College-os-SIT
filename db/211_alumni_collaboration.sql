-- CR-026: alumni collaboration. Alumni are records the office manages (not accounts), with the consent the office
-- recorded: to be contacted at all, and separately to have their email shown to a student the office pairs them with.
-- The office approves a mentoring or project offer before students see it; a student requests it, and the office
-- approves or declines the pairing. Withdrawing consent closes the alum's offers and hides their email again.
CREATE TABLE alumni_record (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 140),
  batch integer NOT NULL CHECK (batch BETWEEN 1950 AND 2100),
  areas text NOT NULL CHECK (length(btrim(areas)) BETWEEN 1 AND 300),
  contact_email text CHECK (contact_email IS NULL OR (length(contact_email) <= 254 AND contact_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  consent_contact boolean NOT NULL DEFAULT false,
  consent_share_email boolean NOT NULL DEFAULT false,
  consent_recorded_on date,
  consent_withdrawn_at timestamptz,
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  CHECK (NOT consent_share_email OR (consent_contact AND contact_email IS NOT NULL)),
  CHECK (NOT consent_contact OR consent_recorded_on IS NOT NULL),
  CHECK (consent_withdrawn_at IS NULL OR NOT (consent_contact OR consent_share_email))
);

CREATE TABLE alumni_offer (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  alumni_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('mentoring','project')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 2000),
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 20),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','approved','closed')),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_by text REFERENCES "user",
  approved_at timestamptz,
  closed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,alumni_id) REFERENCES alumni_record,
  CHECK ((state = 'approved') <= (approved_at IS NOT NULL)),
  CHECK ((state = 'closed') = (closed_at IS NOT NULL))
);

CREATE TABLE alumni_request (
  institution_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 600),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','declined','withdrawn')),
  decided_by text REFERENCES "user",
  decision_note text CHECK (decision_note IS NULL OR length(btrim(decision_note)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,offer_id,student_id),
  FOREIGN KEY (institution_id,offer_id) REFERENCES alumni_offer
);
CREATE INDEX alumni_request_student ON alumni_request (institution_id,student_id);

GRANT SELECT, INSERT ON alumni_record, alumni_offer, alumni_request TO nexus_app;
GRANT UPDATE (consent_contact,consent_share_email,consent_withdrawn_at) ON alumni_record TO nexus_app;
GRANT UPDATE (state,approved_by,approved_at,closed_at) ON alumni_offer TO nexus_app;
GRANT UPDATE (note,state,decided_by,decision_note,created_at,updated_at) ON alumni_request TO nexus_app;
