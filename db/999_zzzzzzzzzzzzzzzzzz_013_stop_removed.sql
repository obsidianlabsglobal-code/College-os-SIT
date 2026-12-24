-- The last stop a rider lost because the office's bus list no longer has it (Dec 24), so "My bus" can say so until they choose
-- another. One row per person, written with the import that removed the stop, dropped when they have a stop again.
CREATE TABLE transport_stop_removal (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  bus_id uuid NOT NULL,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  removed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id),
  FOREIGN KEY (institution_id,bus_id) REFERENCES transport_bus ON DELETE CASCADE
);
GRANT SELECT, INSERT, DELETE ON transport_stop_removal TO nexus_app;
GRANT UPDATE (bus_id,label,removed_at) ON transport_stop_removal TO nexus_app;
