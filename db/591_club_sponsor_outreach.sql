-- CL-034: a sponsorship proposal carries the exact message for the sponsor. The office approves that text
-- before anyone contacts the sponsor; an officer then records that the approved message was sent outside NEXUS.
-- NEXUS itself sends nothing. The message cannot be edited after submission (no UPDATE grant).
ALTER TABLE club_finance_request
  ADD COLUMN sponsor_name text CHECK (sponsor_name IS NULL OR char_length(btrim(sponsor_name)) BETWEEN 1 AND 160),
  ADD COLUMN sponsor_message text CHECK (sponsor_message IS NULL OR char_length(btrim(sponsor_message)) BETWEEN 1 AND 4000),
  ADD COLUMN sent_recorded_by text REFERENCES "user",
  ADD COLUMN sent_recorded_at timestamptz;
ALTER TABLE club_finance_request ADD CONSTRAINT club_finance_sponsor_fields_only_for_sponsorship
  CHECK (kind='sponsorship' OR (sponsor_name IS NULL AND sponsor_message IS NULL AND sent_recorded_at IS NULL AND sent_recorded_by IS NULL));
ALTER TABLE club_finance_request ADD CONSTRAINT club_finance_sent_only_after_approval
  CHECK ((sent_recorded_at IS NULL AND sent_recorded_by IS NULL)
    OR (sent_recorded_at IS NOT NULL AND sent_recorded_by IS NOT NULL AND decision='approved' AND sponsor_message IS NOT NULL));
GRANT UPDATE (sent_recorded_by,sent_recorded_at) ON club_finance_request TO nexus_app;
