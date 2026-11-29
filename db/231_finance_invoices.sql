-- AD-030: finance office invoices. The office records an invoice from a fictional vendor; the principal approves it or
-- returns it with a reason; the office resends a corrected invoice, marks an approved invoice paid against a fictional
-- payment reference, and reconciles it against a fictional statement line. Every step is kept. No money moves.
CREATE TABLE finance_invoice (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  vendor text NOT NULL CHECK (length(btrim(vendor)) BETWEEN 1 AND 140),
  invoice_number text NOT NULL CHECK (invoice_number ~ '^[A-Z0-9][A-Z0-9/_-]{0,39}$'),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1000),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 100 AND 1000000000000),
  invoice_date date NOT NULL,
  due_on date NOT NULL,
  state text NOT NULL DEFAULT 'awaiting_approval' CHECK (state IN ('awaiting_approval','approved','returned','paid','reconciled','cancelled')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  payment_reference text CHECK (payment_reference IS NULL OR payment_reference ~ '^[A-Z0-9][A-Z0-9/_-]{1,39}$'),
  paid_on date,
  statement_line text CHECK (statement_line IS NULL OR statement_line ~ '^[A-Z0-9][A-Z0-9/_-]{1,39}$'),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  CHECK (due_on >= invoice_date),
  CHECK ((state IN ('paid','reconciled')) = (payment_reference IS NOT NULL AND paid_on IS NOT NULL)),
  CHECK ((state = 'reconciled') = (statement_line IS NOT NULL))
);
CREATE UNIQUE INDEX finance_invoice_number ON finance_invoice (institution_id,lower(btrim(vendor)),invoice_number) WHERE state <> 'cancelled';
CREATE UNIQUE INDEX finance_invoice_payment ON finance_invoice (institution_id,payment_reference) WHERE payment_reference IS NOT NULL;
CREATE TABLE finance_invoice_step (
  institution_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq > 0),
  action text NOT NULL CHECK (action IN ('recorded','approved','returned','resent','paid','reconciled','cancelled')),
  actor_id text NOT NULL REFERENCES "user",
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,invoice_id,seq),
  FOREIGN KEY (institution_id,invoice_id) REFERENCES finance_invoice,
  CHECK (action NOT IN ('approved','returned','cancelled','resent') OR note IS NOT NULL)
);
GRANT SELECT, INSERT ON finance_invoice, finance_invoice_step TO nexus_app;
GRANT UPDATE (description,amount_paise,due_on,state,revision,payment_reference,paid_on,statement_line) ON finance_invoice TO nexus_app;
