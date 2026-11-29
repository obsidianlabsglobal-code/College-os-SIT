-- OP-004: a member places a hold on a title with no copy on the shelf; the next free copy goes to the earliest holder, and
-- issuing it to them fulfils the hold. A borrower may renew a book loan once by 14 days unless someone else is waiting.
CREATE TABLE library_hold (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  book_id uuid NOT NULL,
  member_id text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  outcome text CHECK (outcome IN ('fulfilled','cancelled')),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,book_id) REFERENCES library_item,
  CHECK ((ended_at IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX library_hold_open ON library_hold (institution_id,book_id,member_id) WHERE ended_at IS NULL;
GRANT SELECT, INSERT ON library_hold TO nexus_app;
GRANT UPDATE (ended_at,outcome) ON library_hold TO nexus_app;

ALTER TABLE custody_loan ADD COLUMN renewals integer NOT NULL DEFAULT 0 CHECK (renewals BETWEEN 0 AND 1);
GRANT UPDATE (due_on,renewals) ON custody_loan TO nexus_app;
