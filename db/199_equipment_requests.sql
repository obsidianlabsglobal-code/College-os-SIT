-- OP-003: a member requests a piece of equipment for dates and a purpose; a student names a current supervising teacher, who
-- endorses or declines it first. The office approves (no overlap with another approved or handed-over request) or declines
-- with a reason. Handing it over opens the custody loan; the office receives it back and records its condition on that loan.
CREATE TABLE equipment_request (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL,
  requester_id text NOT NULL REFERENCES "user",
  supervisor_id text REFERENCES "user",
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 300),
  from_on date NOT NULL,
  to_on date NOT NULL,
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','declined','cancelled','issued','returned')),
  endorsed_by text REFERENCES "user",
  endorsed_at timestamptz,
  endorse_reason text CHECK (endorse_reason IS NULL OR length(btrim(endorse_reason)) BETWEEN 1 AND 500),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  loan_id uuid,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,resource_id) REFERENCES campus_resource,
  FOREIGN KEY (institution_id,loan_id) REFERENCES custody_loan,
  CHECK (from_on <= to_on AND to_on - from_on <= 30),
  CONSTRAINT equipment_request_endorsement CHECK ((endorsed_by IS NULL) = (endorsed_at IS NULL AND endorse_reason IS NULL)),
  CONSTRAINT equipment_request_endorser CHECK (endorsed_by IS NULL OR endorsed_by = supervisor_id),
  CONSTRAINT equipment_request_decision CHECK ((state = 'requested') <= (decided_by IS NULL AND reason IS NULL)
    AND (state IN ('approved','declined','issued','returned')) <= (decided_by IS NOT NULL AND decided_at IS NOT NULL AND reason IS NOT NULL)),
  CONSTRAINT equipment_request_loan CHECK ((state IN ('issued','returned')) = (loan_id IS NOT NULL)),
  CONSTRAINT equipment_request_overlap EXCLUDE USING gist (institution_id WITH =,resource_id WITH =,daterange(from_on,to_on,'[]') WITH &&)
    WHERE (state IN ('approved','issued'))
);
CREATE UNIQUE INDEX equipment_request_one_loan ON equipment_request (institution_id,loan_id) WHERE loan_id IS NOT NULL;
CREATE INDEX equipment_request_queue ON equipment_request (institution_id,state,from_on);
GRANT SELECT, INSERT ON equipment_request TO nexus_app;
GRANT UPDATE (state,endorsed_by,endorsed_at,endorse_reason,decided_by,decided_at,reason,loan_id,revision) ON equipment_request TO nexus_app;
