-- LE-006: approved budgets and authorized expenditure, kept inside NEXUS with fictional figures; no accounting system,
-- bank or payment is connected. The office drafts one budget per financial year (April to March) with budget heads,
-- optionally per department, in whole paise; the principal approves the revision they read or returns it with a reason.
-- On an approved budget the office charges principal-authorized purchase requests (db/117) to a head as commitments and
-- records expenditure entries against a head with a reference. Entries are never edited; a wrong entry is voided with a
-- reason and stays visible. Only approved budgets are reported.
CREATE TABLE budget (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'
    AND substr(financial_year,6,2)::int = (substr(financial_year,1,4)::int + 1) % 100),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','approved','returned')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 1000),
  drafted_by text NOT NULL REFERENCES "user",
  submitted_by text NOT NULL REFERENCES "user",
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,financial_year),
  CHECK ((state = 'submitted') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (state <> 'returned' OR decision_reason IS NOT NULL),
  CHECK (decided_by IS NULL OR decided_by <> submitted_by)
);

CREATE TABLE budget_head (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  budget_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 1000),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 30),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  department_id uuid,
  allocated_paise bigint NOT NULL CHECK (allocated_paise BETWEEN 1 AND 100000000000000),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,budget_id,id),
  UNIQUE (institution_id,budget_id,revision,position),
  FOREIGN KEY (institution_id,budget_id) REFERENCES budget,
  FOREIGN KEY (institution_id,department_id) REFERENCES department
);

-- A principal-authorized purchase request charged to one head of an approved budget.
CREATE TABLE budget_commitment (
  institution_id uuid NOT NULL,
  request_id uuid NOT NULL,
  budget_id uuid NOT NULL,
  head_id uuid NOT NULL,
  linked_by text NOT NULL REFERENCES "user",
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,request_id),
  UNIQUE (institution_id,head_id,request_id),
  FOREIGN KEY (institution_id,request_id) REFERENCES procurement_request,
  FOREIGN KEY (institution_id,budget_id,head_id) REFERENCES budget_head (institution_id,budget_id,id)
);

CREATE TABLE budget_expenditure (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  budget_id uuid NOT NULL,
  head_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 100000000000000),
  spent_on date NOT NULL,
  reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 80),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 300),
  request_id uuid,
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  voided_by text REFERENCES "user",
  voided_at timestamptz,
  void_reason text CHECK (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 300),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,budget_id,head_id) REFERENCES budget_head (institution_id,budget_id,id),
  -- Spending against a purchase request must be charged to the head that request is committed to.
  FOREIGN KEY (institution_id,head_id,request_id) REFERENCES budget_commitment (institution_id,head_id,request_id),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX budget_expenditure_head ON budget_expenditure (institution_id,head_id,spent_on);

GRANT SELECT, INSERT ON budget, budget_head, budget_commitment, budget_expenditure TO nexus_app;
GRANT UPDATE (title,state,revision,submitted_by,submitted_at,decided_by,decided_at,decision_reason) ON budget TO nexus_app;
GRANT UPDATE (voided_by,voided_at,void_reason) ON budget_expenditure TO nexus_app;
