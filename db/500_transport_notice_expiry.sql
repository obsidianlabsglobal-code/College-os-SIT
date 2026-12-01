-- Each posted notice can expire independently of the incident and its update promise.
ALTER TABLE transport_disruption_notice
  ADD COLUMN expires_at timestamptz,
  ADD CONSTRAINT transport_notice_expiry_order CHECK (
    expires_at IS NULL OR (
      expires_at > published_at AND expires_at <= published_at + interval '168 hours'
      AND (update_by IS NULL OR expires_at >= update_by)
    )
  );
