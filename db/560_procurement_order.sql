-- AD-015: after the principal authorizes a proposal, the office records the purchase order it issued to that vendor
-- (its own order reference and date), and the requester or the office records that the goods were received. Payment is
-- recorded on the finance invoice that bills the request (AD-030, db/233). NEXUS sends nothing to the vendor and moves no money.
ALTER TABLE procurement_request
  ADD COLUMN order_reference text CHECK (order_reference IS NULL OR order_reference ~ '^[A-Z0-9][A-Z0-9/_-]{1,39}$'),
  ADD COLUMN ordered_on date,
  ADD COLUMN ordered_by text REFERENCES "user",
  ADD COLUMN ordered_at timestamptz,
  ADD COLUMN received_on date,
  ADD COLUMN received_note text CHECK (received_note IS NULL OR length(btrim(received_note)) BETWEEN 1 AND 500),
  ADD COLUMN received_by text REFERENCES "user",
  ADD COLUMN received_at timestamptz,
  ADD CONSTRAINT procurement_order_complete CHECK ((order_reference IS NULL) = (ordered_by IS NULL) AND (ordered_by IS NULL) = (ordered_at IS NULL) AND (ordered_at IS NULL) = (ordered_on IS NULL)),
  ADD CONSTRAINT procurement_order_authorized CHECK (ordered_at IS NULL OR state = 'authorized'),
  ADD CONSTRAINT procurement_receipt_complete CHECK ((received_by IS NULL) = (received_at IS NULL) AND (received_at IS NULL) = (received_on IS NULL)),
  ADD CONSTRAINT procurement_receipt_after_order CHECK (received_at IS NULL OR (ordered_at IS NOT NULL AND received_on >= ordered_on));
CREATE UNIQUE INDEX procurement_order_reference ON procurement_request (institution_id,order_reference) WHERE order_reference IS NOT NULL;
GRANT UPDATE (order_reference,ordered_on,ordered_by,ordered_at,received_on,received_note,received_by,received_at) ON procurement_request TO nexus_app;
