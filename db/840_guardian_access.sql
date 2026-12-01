-- GU-001 to GU-011: guardian access, built against the PROPOSED policy in docs/GUARDIAN_POLICY_PROPOSAL.md (not approved).
-- Everything here is off for a college until its office records an approval (guardian_policy_decision); every read re-checks
-- the switch, the verified relationship, a live record-specific grant and the student's current membership.

-- The per-college switch. Append-only: the latest decision decides. Who at the college approved, when, and which policy text.
CREATE TABLE guardian_policy_decision (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  state text NOT NULL CHECK (state IN ('approved','withdrawn')),
  approved_by text CHECK (approved_by IS NULL OR length(btrim(approved_by)) BETWEEN 2 AND 160),
  approved_on date,
  policy_version text CHECK (policy_version IS NULL OR length(btrim(policy_version)) BETWEEN 1 AND 60),
  policy_reference text CHECK (policy_reference IS NULL OR length(btrim(policy_reference)) BETWEEN 1 AND 300),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 300),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  CHECK ((state = 'approved') = (approved_by IS NOT NULL AND approved_on IS NOT NULL AND policy_version IS NOT NULL AND policy_reference IS NOT NULL)),
  CHECK ((state = 'withdrawn') = (reason IS NOT NULL))
);
CREATE INDEX guardian_policy_latest ON guardian_policy_decision (institution_id,seq DESC);

-- A claimed relationship between a student and a guardian's own account. No identity document is stored: only the kind of
-- document the office checked offline, the outcome, and who checked it.
CREATE TABLE guardian_link (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  guardian_email text NOT NULL CHECK (guardian_email = lower(btrim(guardian_email)) AND guardian_email ~ '^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$'),
  relationship text NOT NULL CHECK (relationship IN ('parent','legal_guardian','other_family','sponsor')),
  initiated_by text NOT NULL CHECK (initiated_by IN ('student','office')),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  student_confirmed_at timestamptz,
  guardian_id text REFERENCES "user",
  guardian_name text CHECK (guardian_name IS NULL OR length(btrim(guardian_name)) BETWEEN 2 AND 120),
  guardian_accepted_at timestamptz,
  evidence_type text CHECK (evidence_type IN ('government_photo_id','college_admission_record','birth_certificate','guardianship_order','other')),
  identity_outcome text CHECK (identity_outcome IN ('verified','not_verified')),
  identity_checked_by text REFERENCES "user",
  identity_checked_at timestamptz,
  ended_at timestamptz,
  ended_by text REFERENCES "user",
  end_reason text CHECK (end_reason IN ('student_ended','guardian_ended','office_ended','not_verified')),
  PRIMARY KEY (institution_id,id),
  CHECK (guardian_id IS NULL OR guardian_id <> student_id),
  CHECK ((guardian_id IS NULL) = (guardian_accepted_at IS NULL) AND (guardian_id IS NULL) = (guardian_name IS NULL)),
  CHECK ((identity_outcome IS NULL) = (identity_checked_by IS NULL) AND (identity_outcome IS NULL) = (identity_checked_at IS NULL)
    AND (identity_outcome IS NULL) = (evidence_type IS NULL)),
  CHECK (identity_outcome IS NULL OR guardian_id IS NOT NULL),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL) AND (ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (initiated_by = 'office' OR student_confirmed_at IS NOT NULL)
);
CREATE UNIQUE INDEX guardian_link_open ON guardian_link (institution_id,student_id,guardian_email) WHERE ended_at IS NULL;
CREATE INDEX guardian_link_guardian ON guardian_link (guardian_id) WHERE ended_at IS NULL;
CREATE INDEX guardian_link_email ON guardian_link (guardian_email) WHERE ended_at IS NULL;

-- A student's record-specific, purpose-bound, expiring grant. Never edited: a change is a revocation and a new grant, so the rows
-- are the consent history.
CREATE TABLE guardian_grant (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL,
  record_types text[] NOT NULL CHECK (cardinality(record_types) BETWEEN 1 AND 7
    AND record_types <@ ARRAY['progress','attendance','notices','messages','service_requests','transport','meetings']::text[]),
  request_categories text[] NOT NULL DEFAULT '{}' CHECK (request_categories <@ ARRAY['enrollment_letter','examinations','fees','library','transport','other']::text[]),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 3 AND 300),
  granted_by text NOT NULL REFERENCES "user",
  starts_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by text REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,link_id) REFERENCES guardian_link,
  CHECK (expires_at > starts_at AND expires_at <= starts_at + interval '180 days'),
  CHECK (('service_requests' = ANY(record_types)) = (cardinality(request_categories) > 0)),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX guardian_grant_link ON guardian_grant (institution_id,link_id);

-- GU-008: the in-app channel between a guardian and one of the student's authorized teachers. Nothing is emailed or texted.
CREATE TABLE guardian_message (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL,
  faculty_id text NOT NULL REFERENCES "user",
  author_id text NOT NULL REFERENCES "user",
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,link_id) REFERENCES guardian_link
);
CREATE INDEX guardian_message_thread ON guardian_message (institution_id,link_id,faculty_id,sent_at);

-- GU-011: a meeting the guardian asks for; the teacher accepts or declines, then records whether it was held.
CREATE TABLE guardian_meeting (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL,
  faculty_id text NOT NULL REFERENCES "user",
  requested_by text NOT NULL REFERENCES "user",
  topic text NOT NULL CHECK (length(btrim(topic)) BETWEEN 3 AND 300),
  starts_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','accepted','declined','cancelled','held','missed')),
  place text CHECK (place IS NULL OR length(btrim(place)) BETWEEN 1 AND 160),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  decided_at timestamptz,
  attendance_recorded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,link_id) REFERENCES guardian_link,
  CHECK ((state = 'requested') = (decided_at IS NULL)),
  CHECK (state NOT IN ('accepted','held','missed') OR place IS NOT NULL),
  CHECK ((state IN ('held','missed')) = (attendance_recorded_at IS NOT NULL))
);
CREATE INDEX guardian_meeting_link ON guardian_meeting (institution_id,link_id,starts_at);
CREATE INDEX guardian_meeting_faculty ON guardian_meeting (institution_id,faculty_id,starts_at);

-- GU-009: a service request a guardian raised under a delegated grant. It is still the student's request.
ALTER TABLE service_request ADD COLUMN guardian_link_id uuid,
  ADD CONSTRAINT service_request_guardian_link FOREIGN KEY (institution_id,guardian_link_id) REFERENCES guardian_link;

-- GU-007: an office notice for the whole college can also be shared with guardians who hold a notices grant.
ALTER TABLE notice ADD COLUMN for_guardians boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT notice_guardians_from_office CHECK (NOT for_guardians OR (author_role = 'admin' AND department_id IS NULL AND offering_id IS NULL AND building IS NULL));

GRANT SELECT, INSERT ON guardian_policy_decision, guardian_link, guardian_grant, guardian_message, guardian_meeting TO nexus_app;
GRANT UPDATE (student_confirmed_at,guardian_id,guardian_name,guardian_accepted_at,evidence_type,identity_outcome,identity_checked_by,identity_checked_at,
  ended_at,ended_by,end_reason) ON guardian_link TO nexus_app;
GRANT UPDATE (revoked_at,revoked_by) ON guardian_grant TO nexus_app;
GRANT UPDATE (state,place,note,decided_at,attendance_recorded_at) ON guardian_meeting TO nexus_app;
