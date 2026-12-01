-- AD-030: an invoice may name the authorized purchase request (AD-015, db/117) it bills for. lib/finance-invoices.ts checks
-- that the request is authorized and that the vendor and amount match its chosen proposal. One live invoice per request.
ALTER TABLE finance_invoice ADD COLUMN purchase_request_id uuid,
  ADD CONSTRAINT finance_invoice_purchase_fkey FOREIGN KEY (institution_id,purchase_request_id) REFERENCES procurement_request (institution_id,id);
CREATE UNIQUE INDEX finance_invoice_purchase ON finance_invoice (institution_id,purchase_request_id)
  WHERE purchase_request_id IS NOT NULL AND state <> 'cancelled';
