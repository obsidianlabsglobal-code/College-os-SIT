-- "Your data" in Settings: who answers privacy questions at a college, and requests to have one's data deleted. A request is a
-- record the college answers; nothing here deletes anything.
ALTER TABLE institution_profile ADD COLUMN privacy_contact text CHECK (privacy_contact IS NULL OR length(btrim(privacy_contact)) BETWEEN 2 AND 120);
ALTER TABLE institution_profile ADD COLUMN privacy_reach text CHECK (privacy_reach IS NULL OR length(btrim(privacy_reach)) BETWEEN 3 AND 200);
ALTER TABLE institution_profile ADD CHECK ((privacy_contact IS NULL) = (privacy_reach IS NULL));
GRANT UPDATE (privacy_contact,privacy_reach) ON institution_profile TO nexus_app;

CREATE TABLE deletion_request (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  what text NOT NULL CHECK (what IN ('everything','part')),
  details text CHECK (details IS NULL OR length(btrim(details)) BETWEEN 1 AND 1000),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','withdrawn','agreed','partly','declined')),
  asked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  answer text CHECK (answer IS NULL OR length(btrim(answer)) BETWEEN 1 AND 1000),
  answered_by text REFERENCES "user",
  closed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK (what = 'everything' OR details IS NOT NULL),
  CHECK ((state = 'open') = (closed_at IS NULL)),
  CHECK ((state IN ('agreed','partly','declined')) = (answered_by IS NOT NULL) AND (answered_by IS NULL) = (answer IS NULL))
);
-- One open request per person and college.
CREATE UNIQUE INDEX deletion_request_open ON deletion_request (institution_id,account_id) WHERE state = 'open';
CREATE INDEX deletion_request_account ON deletion_request (account_id);
GRANT SELECT, INSERT ON deletion_request TO nexus_app;
GRANT UPDATE (state,answer,answered_by,closed_at) ON deletion_request TO nexus_app;
