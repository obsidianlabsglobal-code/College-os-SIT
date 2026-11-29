CREATE TABLE club_finance_request (
  institution_id uuid NOT NULL, club_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('budget','sponsorship')), title text NOT NULL, justification text NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000),
  submitted_by text NOT NULL REFERENCES "user", submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by text REFERENCES "user", reviewed_at timestamptz, decision text CHECK (decision IN ('approved','declined')),
  reason text, PRIMARY KEY (institution_id,id), FOREIGN KEY (institution_id,club_id) REFERENCES club,
  CHECK ((reviewed_by IS NULL AND reviewed_at IS NULL AND decision IS NULL AND reason IS NULL)
      OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND decision IS NOT NULL AND reason IS NOT NULL AND reviewed_by<>submitted_by))
);
CREATE INDEX club_finance_by_club ON club_finance_request (institution_id,club_id,submitted_at DESC);
CREATE TABLE club_expenditure_evidence (
  institution_id uuid NOT NULL, budget_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(),
  amount_paise integer NOT NULL CHECK (amount_paise>0), office_reference text NOT NULL, summary text NOT NULL,
  recorded_by text NOT NULL REFERENCES "user", recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (institution_id,id), FOREIGN KEY (institution_id,budget_id) REFERENCES club_finance_request
);
CREATE UNIQUE INDEX club_expenditure_unique_reference ON club_expenditure_evidence (institution_id,budget_id,lower(office_reference));

CREATE TABLE club_equipment_custody (
  institution_id uuid NOT NULL, booking_id uuid NOT NULL, resource_id uuid NOT NULL,
  recipient_id text NOT NULL REFERENCES "user", handed_over_by text NOT NULL REFERENCES "user",
  checked_out_at timestamptz NOT NULL DEFAULT now(), checkout_note text NOT NULL,
  received_by text REFERENCES "user", returned_at timestamptz, return_note text, condition text CHECK (condition IN ('ready','inspection')), inspection_cleared_at timestamptz,
  CHECK (inspection_cleared_at IS NULL OR condition IS NOT DISTINCT FROM 'inspection'),
  PRIMARY KEY (institution_id,booking_id),
  FOREIGN KEY (institution_id,booking_id) REFERENCES resource_booking, FOREIGN KEY (institution_id,resource_id) REFERENCES campus_resource,
  CHECK ((received_by IS NULL AND returned_at IS NULL AND return_note IS NULL AND condition IS NULL)
      OR (received_by IS NOT NULL AND returned_at IS NOT NULL AND return_note IS NOT NULL AND condition IS NOT NULL))
);
CREATE UNIQUE INDEX club_equipment_one_outstanding ON club_equipment_custody (institution_id,resource_id) WHERE returned_at IS NULL;
GRANT SELECT,INSERT ON club_finance_request,club_expenditure_evidence,club_equipment_custody TO nexus_app;
GRANT UPDATE (reviewed_by,reviewed_at,decision,reason) ON club_finance_request TO nexus_app;
GRANT UPDATE (received_by,returned_at,return_note,condition,inspection_cleared_at) ON club_equipment_custody TO nexus_app;
