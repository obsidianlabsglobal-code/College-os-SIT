-- OP-016: per-record history reads audit metadata by the record it is about.
CREATE INDEX audit_event_entity ON audit_event (institution_id,entity_id,occurred_at,id);
