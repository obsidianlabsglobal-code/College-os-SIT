-- CR-035 Intellectual property disclosure: an inventor files a private disclosure with co-inventors who accept; it is
-- routed to the principal, the only reviewer, who records an assessment and a decision. No public view exists.
CREATE TABLE ip_disclosure (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  filed_by text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 5000),
  prior_publication boolean,
  publication_note text CHECK (publication_note IS NULL OR length(btrim(publication_note)) BETWEEN 1 AND 1000),
  funding_source text CHECK (funding_source IS NULL OR length(btrim(funding_source)) BETWEEN 1 AND 300),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','filed','under_review','returned','protect','release','withdrawn')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  filed_at timestamptz,
  assessment text CHECK (assessment IS NULL OR length(btrim(assessment)) BETWEEN 1 AND 3000),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK (state IN ('draft','withdrawn') OR filed_at IS NOT NULL),
  CHECK (state NOT IN ('returned','protect','release') OR (assessment IS NOT NULL AND decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX ip_disclosure_review ON ip_disclosure (institution_id,state,filed_at);

CREATE TABLE ip_inventor (
  institution_id uuid NOT NULL,
  disclosure_id uuid NOT NULL,
  account_id text NOT NULL REFERENCES "user",
  invited_by text NOT NULL REFERENCES "user",
  invited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  accepted_at timestamptz,
  declined_at timestamptz,
  ended_at timestamptz,
  PRIMARY KEY (institution_id,disclosure_id,account_id),
  FOREIGN KEY (institution_id,disclosure_id) REFERENCES ip_disclosure,
  CHECK (accepted_at IS NULL OR declined_at IS NULL)
);
CREATE INDEX ip_inventor_account ON ip_inventor (institution_id,account_id) WHERE ended_at IS NULL AND declined_at IS NULL;

GRANT SELECT, INSERT ON ip_disclosure, ip_inventor TO nexus_app;
GRANT UPDATE (title,description,prior_publication,publication_note,funding_source,state,revision,filed_at,assessment,decided_by,decided_at)
  ON ip_disclosure TO nexus_app;
GRANT UPDATE (invited_by,invited_at,accepted_at,declined_at,ended_at) ON ip_inventor TO nexus_app;
