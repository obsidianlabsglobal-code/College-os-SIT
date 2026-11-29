-- INV-012: verified skill and achievement passport. A student picks verified records they already own (issued
-- certificates, accepted milestone evidence, published results, completed fixtures) and shares a link that expires.
-- Only a SHA-256 fingerprint of the link token is stored. Items keep a snapshot of what was shared (title, issuer,
-- date, source revision); the public check re-reads each source so a revoked or changed record shows as such.
CREATE TABLE skill_passport (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 120),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  request_id uuid NOT NULL,
  show_name boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,student_id,request_id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '366 days'),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX skill_passport_student ON skill_passport (institution_id,student_id,created_at DESC);
CREATE INDEX skill_passport_created ON skill_passport (institution_id,created_at);

CREATE TABLE skill_passport_item (
  institution_id uuid NOT NULL,
  passport_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
  source text NOT NULL CHECK (source IN ('certificate','milestone','result','participation')),
  source_id uuid NOT NULL,
  source_revision integer NOT NULL CHECK (source_revision > 0),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  detail text NOT NULL CHECK (length(detail) <= 300),
  issuer text NOT NULL CHECK (length(btrim(issuer)) BETWEEN 1 AND 300),
  issued_on date NOT NULL,
  PRIMARY KEY (institution_id,passport_id,source,source_id),
  UNIQUE (institution_id,passport_id,position),
  FOREIGN KEY (institution_id,passport_id) REFERENCES skill_passport
);

-- One row per public check: what the verifier was shown, never who they are.
CREATE TABLE skill_passport_verification (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  passport_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('shown','expired','revoked')),
  valid_items smallint NOT NULL DEFAULT 0 CHECK (valid_items >= 0),
  invalid_items smallint NOT NULL DEFAULT 0 CHECK (invalid_items >= 0),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,passport_id) REFERENCES skill_passport,
  CHECK (outcome = 'shown' OR (valid_items = 0 AND invalid_items = 0))
);
CREATE INDEX skill_passport_verification_passport ON skill_passport_verification (institution_id,passport_id,verified_at);

GRANT SELECT, INSERT ON skill_passport, skill_passport_item, skill_passport_verification TO nexus_app;
GRANT UPDATE (revoked_at) ON skill_passport TO nexus_app;
