-- AD-015: purchase requests from teaching staff, vendor proposals the office records and compares, and the principal's
-- authorization of one proposal (or a decline) with a reason. Amounts are quoted figures only; NEXUS places no order and
-- moves no money.
CREATE TABLE procurement_request (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL,
  requested_by text NOT NULL REFERENCES "user",
  item text NOT NULL CHECK (length(btrim(item)) BETWEEN 1 AND 160),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 1000),
  needed_by date NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','submitted','authorized','declined','withdrawn')),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  submitted_by text REFERENCES "user",
  submitted_at timestamptz,
  recommendation text CHECK (recommendation IS NULL OR length(btrim(recommendation)) BETWEEN 1 AND 500),
  chosen_proposal uuid,
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK ((submitted_at IS NULL) = (submitted_by IS NULL) AND (submitted_at IS NULL) = (recommendation IS NULL)),
  CHECK (state NOT IN ('submitted','authorized','declined') OR submitted_at IS NOT NULL),
  CHECK ((state IN ('authorized','declined')) = (decided_at IS NOT NULL AND decided_by IS NOT NULL AND decision_reason IS NOT NULL)),
  CHECK ((state = 'authorized') = (chosen_proposal IS NOT NULL))
);
CREATE TABLE procurement_proposal (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  vendor text NOT NULL CHECK (length(btrim(vendor)) BETWEEN 1 AND 160),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  delivery_days integer NOT NULL CHECK (delivery_days BETWEEN 0 AND 365),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,request_id,id),
  FOREIGN KEY (institution_id,request_id) REFERENCES procurement_request
);
-- The authorized proposal must belong to the same request.
ALTER TABLE procurement_request ADD FOREIGN KEY (institution_id,id,chosen_proposal) REFERENCES procurement_proposal (institution_id,request_id,id);
GRANT SELECT, INSERT ON procurement_request, procurement_proposal TO nexus_app;
GRANT UPDATE (state,submitted_by,submitted_at,recommendation,chosen_proposal,decided_by,decided_at,decision_reason) ON procurement_request TO nexus_app;
