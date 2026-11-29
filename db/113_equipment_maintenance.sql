-- DH-019: the office schedules maintenance for a piece of equipment with a due date and records its outcome.
-- Department heads and the office see the next due service and anything overdue. One open service per item.
CREATE TABLE equipment_maintenance (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL,
  task text NOT NULL CHECK (length(btrim(task)) BETWEEN 1 AND 200),
  due_on date NOT NULL,
  scheduled_by text NOT NULL REFERENCES "user",
  scheduled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  completed_by text REFERENCES "user",
  outcome text CHECK (outcome IN ('serviced','needs_repair','retired')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,resource_id) REFERENCES campus_resource,
  CHECK ((completed_at IS NULL) = (completed_by IS NULL) AND (completed_at IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX equipment_one_open_service ON equipment_maintenance (institution_id,resource_id) WHERE completed_at IS NULL;
GRANT SELECT, INSERT ON equipment_maintenance TO nexus_app;
GRANT UPDATE (completed_at,completed_by,outcome,note) ON equipment_maintenance TO nexus_app;
