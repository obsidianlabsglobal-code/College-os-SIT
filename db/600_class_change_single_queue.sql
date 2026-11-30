-- FC-004 and AGFT-007 share one office queue: class_change_request. Copy every FC-004 class_change_proposal row into it,
-- keeping its id (so existing audit events still point at it), status, reasons, decider and timestamps, then stop writes
-- to the retired table. The table is kept, read-only, as the record of what was copied.
DO $$
BEGIN
  -- Refuse rather than drop or alter a row the kept queue cannot hold as it is.
  IF EXISTS (SELECT 1 FROM class_change_proposal p WHERE p.starts_at::date <> p.ends_at::date
      OR (p.status = 'rejected' AND p.decision_reason IS NULL)
      OR length(btrim(coalesce(p.decision_reason, 'x'))) NOT BETWEEN 1 AND 500
      OR EXISTS (SELECT 1 FROM class_change_request q WHERE q.institution_id = p.institution_id AND q.id = p.id)
      OR (p.status = 'pending' AND EXISTS (SELECT 1 FROM class_change_request q
        WHERE q.institution_id = p.institution_id AND q.session_id = p.session_id AND q.state = 'pending'))) THEN
    RAISE EXCEPTION 'class_change_proposal has rows that cannot be copied unchanged into class_change_request; resolve them first';
  END IF;
END $$;

INSERT INTO class_change_request (institution_id, id, session_id, session_revision, requested_by, starts_local, ends_local, reason,
  state, decided_by, decided_at, decision_reason, created_at)
SELECT institution_id, id, session_id, session_revision, faculty_id, starts_at, ends_at, reason,
  status, decided_by, decided_at, decision_reason, created_at
FROM class_change_proposal;

REVOKE INSERT, UPDATE ON class_change_proposal FROM nexus_app;
