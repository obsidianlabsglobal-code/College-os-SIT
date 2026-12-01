ALTER TABLE transport_replacement ADD COLUMN confirmed_at timestamptz;
ALTER TABLE transport_replacement ADD COLUMN announced_at timestamptz;
ALTER TABLE transport_replacement ADD COLUMN announced_sequence int CHECK (announced_sequence > 0);
ALTER TABLE transport_replacement ADD CONSTRAINT transport_replacement_release CHECK (
  (announced_at IS NULL)=(announced_sequence IS NULL) AND (announced_at IS NULL OR (confirmed_at IS NOT NULL AND announced_at>=confirmed_at))
);
GRANT UPDATE (confirmed_at,announced_at,announced_sequence) ON transport_replacement TO nexus_app;
