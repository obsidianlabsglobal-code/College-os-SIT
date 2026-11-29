-- CR-034: grant applications. The office records funding calls; a teacher drafts an application against an open call with
-- a budget in whole rupees (stored as paise); the department head and then the principal approve or return it; the office
-- records the funder's decision. Each step is kept. NEXUS sends nothing to funders and moves no money.
CREATE TABLE grant_call (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  funder text NOT NULL CHECK (length(btrim(funder)) BETWEEN 1 AND 140),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  closes_on date NOT NULL,
  max_paise bigint NOT NULL CHECK (max_paise BETWEEN 100 AND 1000000000000),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id)
);
CREATE TABLE grant_application (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL,
  department_id uuid NOT NULL,
  applicant_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 3000),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','hod_review','principal_review','approved','awarded','not_awarded','withdrawn')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  awarded_paise bigint CHECK (awarded_paise IS NULL OR awarded_paise > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,call_id) REFERENCES grant_call,
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK ((state='awarded') = (awarded_paise IS NOT NULL))
);
CREATE TABLE grant_budget_line (
  institution_id uuid NOT NULL,
  application_id uuid NOT NULL,
  line integer NOT NULL CHECK (line BETWEEN 1 AND 1000),
  category text NOT NULL CHECK (category IN ('equipment','consumables','travel','personnel','other')),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 200),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 100 AND 1000000000000),
  PRIMARY KEY (institution_id,application_id,line),
  FOREIGN KEY (institution_id,application_id) REFERENCES grant_application
);
CREATE TABLE grant_step (
  institution_id uuid NOT NULL,
  application_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq > 0),
  action text NOT NULL CHECK (action IN ('submitted','hod_approved','hod_returned','principal_approved','principal_returned','awarded','not_awarded','withdrawn')),
  actor_id text NOT NULL REFERENCES "user",
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 1000),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,application_id,seq),
  FOREIGN KEY (institution_id,application_id) REFERENCES grant_application
);
GRANT SELECT, INSERT ON grant_call, grant_application, grant_budget_line, grant_step TO nexus_app;
GRANT UPDATE (withdrawn_at) ON grant_call TO nexus_app;
GRANT UPDATE (title,summary,state,revision,awarded_paise) ON grant_application TO nexus_app;
GRANT DELETE ON grant_budget_line TO nexus_app;
