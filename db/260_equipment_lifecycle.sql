-- OP-005: equipment lifecycle. An item is in service, under repair, retired or disposed. The office moves an item between in
-- service, under repair and retired with a reason; disposing of a retired item is proposed by the office and approved or declined
-- by the principal. Every change is kept. Only items in service can be lent, reserved or handed over; retired and disposed items
-- cannot be moved. The database refuses a loan or a move that breaks this, whatever the caller.
ALTER TABLE campus_resource ADD COLUMN lifecycle text NOT NULL DEFAULT 'in_service'
    CHECK (lifecycle IN ('in_service','under_repair','retired','disposed')),
  ADD CONSTRAINT campus_resource_lifecycle_kind CHECK (kind = 'equipment' OR lifecycle = 'in_service');
GRANT UPDATE (lifecycle) ON campus_resource TO nexus_app;

CREATE TABLE equipment_lifecycle_change (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL,
  from_state text NOT NULL CHECK (from_state IN ('in_service','under_repair','retired')),
  to_state text NOT NULL CHECK (to_state IN ('in_service','under_repair','retired','disposed')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  requested_by text NOT NULL REFERENCES "user",
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'applied' CHECK (state IN ('applied','proposed','approved','declined')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,resource_id) REFERENCES campus_resource,
  CHECK (from_state <> to_state),
  CONSTRAINT equipment_lifecycle_disposal CHECK ((to_state = 'disposed') = (state <> 'applied') AND (to_state <> 'disposed' OR from_state = 'retired')),
  CONSTRAINT equipment_lifecycle_decision CHECK ((state IN ('approved','declined')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL AND decision_reason IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE UNIQUE INDEX equipment_one_disposal_proposal ON equipment_lifecycle_change (institution_id,resource_id) WHERE state = 'proposed';
CREATE INDEX equipment_lifecycle_history ON equipment_lifecycle_change (institution_id,resource_id,requested_at);
GRANT SELECT, INSERT ON equipment_lifecycle_change TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason) ON equipment_lifecycle_change TO nexus_app;

-- Each table gets its own guard, because a trigger function cannot read a column that its table does not have.
CREATE FUNCTION equipment_loan_in_service() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.resource_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM campus_resource r
      WHERE r.institution_id = NEW.institution_id AND r.id = NEW.resource_id AND r.lifecycle = 'in_service') THEN
    RAISE EXCEPTION 'equipment is not in service' USING ERRCODE = 'check_violation', CONSTRAINT = 'equipment_in_service';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION equipment_move_in_service() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM campus_resource r WHERE r.institution_id = NEW.institution_id AND r.id = NEW.resource_id AND r.lifecycle IN ('retired','disposed')) THEN
    RAISE EXCEPTION 'retired or disposed equipment cannot be moved' USING ERRCODE = 'check_violation', CONSTRAINT = 'equipment_in_service';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION equipment_request_in_service() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IN ('approved','issued') AND NOT EXISTS (SELECT 1 FROM campus_resource r
      WHERE r.institution_id = NEW.institution_id AND r.id = NEW.resource_id AND r.lifecycle = 'in_service') THEN
    RAISE EXCEPTION 'equipment is not in service' USING ERRCODE = 'check_violation', CONSTRAINT = 'equipment_in_service';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER custody_loan_in_service BEFORE INSERT ON custody_loan FOR EACH ROW EXECUTE FUNCTION equipment_loan_in_service();
CREATE TRIGGER equipment_move_in_service BEFORE INSERT ON equipment_move FOR EACH ROW EXECUTE FUNCTION equipment_move_in_service();
CREATE TRIGGER equipment_request_in_service BEFORE INSERT OR UPDATE OF state ON equipment_request FOR EACH ROW EXECUTE FUNCTION equipment_request_in_service();
