-- OP-014: a student's room or lab request needs two approvals in order: the named supervising teacher endorses it (or
-- declines it) with a reason, then the office decides. Each step raises the revision recorded in the audit event.
ALTER TABLE facility_booking
  ADD COLUMN endorsed_by text REFERENCES "user",
  ADD COLUMN endorsed_at timestamptz,
  ADD COLUMN endorse_reason text CHECK (endorse_reason IS NULL OR length(btrim(endorse_reason)) BETWEEN 1 AND 500),
  ADD COLUMN revision integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT facility_booking_endorsement CHECK ((endorsed_by IS NULL) = (endorsed_at IS NULL AND endorse_reason IS NULL)),
  ADD CONSTRAINT facility_booking_endorser CHECK (endorsed_by IS NULL OR endorsed_by = supervisor_id);
GRANT UPDATE (endorsed_by,endorsed_at,endorse_reason,revision) ON facility_booking TO nexus_app;
