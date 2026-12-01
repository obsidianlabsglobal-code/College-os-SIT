-- AD-019 / AD-025 / AD-026: two further bounded duties the office lends (the library desk, and one named lab), a lab's
-- inventory and maintenance log, and a reviewed import of a fictional external library catalogue file.
ALTER TABLE delegation DROP CONSTRAINT delegation_duty_check;
ALTER TABLE delegation ADD CONSTRAINT delegation_duty_check CHECK (duty IN ('exam_cell','calendar','library','lab'));
ALTER TABLE delegation ADD COLUMN lab_id uuid;
ALTER TABLE delegation ADD CONSTRAINT delegation_lab_fk FOREIGN KEY (institution_id,lab_id) REFERENCES campus_resource;
ALTER TABLE delegation ADD CONSTRAINT delegation_lab_scope CHECK ((duty = 'lab') = (lab_id IS NOT NULL));

-- AD-026: equipment the office places in a lab (one lab per item). Lab staff manage only their lab's items.
CREATE TABLE lab_equipment (
  institution_id uuid NOT NULL REFERENCES institution,
  equipment_id uuid NOT NULL,
  lab_id uuid NOT NULL,
  assigned_by text NOT NULL REFERENCES "user",
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,equipment_id),
  FOREIGN KEY (institution_id,equipment_id) REFERENCES campus_resource,
  FOREIGN KEY (institution_id,lab_id) REFERENCES campus_resource
);
CREATE INDEX lab_equipment_lab ON lab_equipment (institution_id,lab_id);
GRANT SELECT, INSERT, DELETE ON lab_equipment TO nexus_app;

-- AD-026: service, calibration and fault records for a lab's equipment; an open record can take the item out of service.
CREATE TABLE lab_maintenance (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL,
  equipment_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('service','calibration','fault')),
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 500),
  out_of_service boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','done')),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_by text REFERENCES "user",
  closed_at timestamptz,
  outcome text CHECK (outcome IS NULL OR length(btrim(outcome)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,lab_id) REFERENCES campus_resource,
  FOREIGN KEY (institution_id,equipment_id) REFERENCES campus_resource,
  CHECK ((state = 'open') = (closed_at IS NULL AND closed_by IS NULL AND outcome IS NULL))
);
CREATE INDEX lab_maintenance_open ON lab_maintenance (institution_id,equipment_id) WHERE state = 'open';
GRANT SELECT, INSERT ON lab_maintenance TO nexus_app;
GRANT UPDATE (state,closed_by,closed_at,outcome) ON lab_maintenance TO nexus_app;

-- AD-025: an optional ISBN on holdings, used to catch duplicates when a catalogue file is imported.
ALTER TABLE library_item ADD COLUMN isbn text CHECK (isbn IS NULL OR isbn ~ '^([0-9]{9}[0-9X]|[0-9]{13})$');
CREATE UNIQUE INDEX library_item_isbn ON library_item (institution_id,isbn) WHERE isbn IS NOT NULL;

-- AD-025: a fictional external catalogue file staged for the office's review. Nothing reaches the holdings until the
-- office applies the reviewed rows; each row keeps whether it duplicates a holding or an earlier line of the file.
CREATE TABLE library_import (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (length(btrim(source)) BETWEEN 1 AND 120),
  filename text NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 200),
  state text NOT NULL DEFAULT 'review' CHECK (state IN ('review','applied','discarded')),
  uploaded_by text NOT NULL REFERENCES "user",
  uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  added integer CHECK (added IS NULL OR added >= 0),
  merged integer CHECK (merged IS NULL OR merged >= 0),
  skipped integer CHECK (skipped IS NULL OR skipped >= 0),
  PRIMARY KEY (institution_id,id),
  CHECK ((state = 'review') = (decided_at IS NULL AND decided_by IS NULL)),
  CHECK ((state = 'applied') = (added IS NOT NULL AND merged IS NOT NULL AND skipped IS NOT NULL))
);
CREATE TABLE library_import_row (
  institution_id uuid NOT NULL,
  import_id uuid NOT NULL,
  line integer NOT NULL CHECK (line BETWEEN 2 AND 1001),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  author text NOT NULL CHECK (length(btrim(author)) BETWEEN 1 AND 160),
  isbn text CHECK (isbn IS NULL OR isbn ~ '^([0-9]{9}[0-9X]|[0-9]{13})$'),
  copies integer NOT NULL CHECK (copies BETWEEN 1 AND 500),
  duplicate text NOT NULL CHECK (duplicate IN ('none','holding','file')),
  match_id uuid,
  action text NOT NULL CHECK (action IN ('add','add_copies','skip')),
  PRIMARY KEY (institution_id,import_id,line),
  FOREIGN KEY (institution_id,import_id) REFERENCES library_import,
  FOREIGN KEY (institution_id,match_id) REFERENCES library_item,
  CHECK ((duplicate = 'holding') = (match_id IS NOT NULL)),
  CHECK (action <> 'add_copies' OR match_id IS NOT NULL)
);
GRANT SELECT, INSERT ON library_import, library_import_row TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,added,merged,skipped) ON library_import TO nexus_app;
GRANT UPDATE (action) ON library_import_row TO nexus_app;
