-- CR-021: industry challenges. The office records an industry partner (a record, not an account) and a problem brief
-- from it. A brief is visible to eligible students only after the office publishes it. A student starts a proposal,
-- classmates opt in with the proposal's join code, the lead submits, and the office shortlists and decides. Students
-- see only proposals they belong to. Partner notes stay with the office.
CREATE TABLE industry_partner (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 140),
  office_note text NOT NULL DEFAULT '' CHECK (length(office_note) <= 500),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE UNIQUE INDEX industry_partner_name ON industry_partner (institution_id,lower(btrim(name)));

CREATE TABLE industry_challenge (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  brief text NOT NULL CHECK (length(btrim(brief)) BETWEEN 1 AND 3000),
  department_id uuid,
  team_limit integer NOT NULL CHECK (team_limit BETWEEN 1 AND 6),
  deadline date NOT NULL,
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','published','closed')),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_by text REFERENCES "user",
  published_at timestamptz,
  closed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,partner_id) REFERENCES industry_partner,
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK ((state = 'draft') = (published_at IS NULL)),
  CHECK ((state = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX industry_challenge_published ON industry_challenge (institution_id,deadline,id) WHERE state = 'published';

CREATE TABLE challenge_proposal (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  challenge_id uuid NOT NULL,
  lead_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 3000),
  join_code text NOT NULL CHECK (join_code ~ '^[A-HJ-NP-Z2-9]{8}$'),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','submitted','shortlisted','selected','not_selected','withdrawn')),
  submitted_at timestamptz,
  decided_by text REFERENCES "user",
  decision_note text CHECK (decision_note IS NULL OR length(btrim(decision_note)) BETWEEN 1 AND 500),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,challenge_id,id),
  UNIQUE (institution_id,join_code),
  FOREIGN KEY (institution_id,challenge_id) REFERENCES industry_challenge,
  CHECK (state IN ('draft','withdrawn') OR submitted_at IS NOT NULL)
);

CREATE TABLE challenge_proposal_member (
  institution_id uuid NOT NULL,
  challenge_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  is_lead boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  left_at timestamptz,
  PRIMARY KEY (institution_id,proposal_id,student_id),
  FOREIGN KEY (institution_id,challenge_id,proposal_id) REFERENCES challenge_proposal (institution_id,challenge_id,id),
  CHECK (NOT (is_lead AND left_at IS NOT NULL))
);
-- One active proposal per student per challenge.
CREATE UNIQUE INDEX challenge_member_one_proposal ON challenge_proposal_member (institution_id,challenge_id,student_id) WHERE left_at IS NULL;
CREATE INDEX challenge_member_student ON challenge_proposal_member (institution_id,student_id) WHERE left_at IS NULL;

GRANT SELECT, INSERT ON industry_partner, industry_challenge, challenge_proposal, challenge_proposal_member TO nexus_app;
GRANT UPDATE (state,published_by,published_at,closed_at) ON industry_challenge TO nexus_app;
GRANT UPDATE (title,summary,state,submitted_at,decided_by,decision_note,updated_at) ON challenge_proposal TO nexus_app;
GRANT UPDATE (joined_at,left_at) ON challenge_proposal_member TO nexus_app;
