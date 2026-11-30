-- ID-013: adoption assessment. For each area of college work the office records what NEXUS does there: replace the
-- current system, integrate with it, overlay on it (NEXUS beside it, read-only) or not now, with the current system's
-- name, a reason and the institutional owner who agrees. The owner confirms it from their own account. A changed decision
-- is a new version of the area; the highest version is the decision in force and earlier versions stay as history.
CREATE TABLE adoption_decision (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  area text NOT NULL CHECK (area IN ('attendance','timetable','fees','transport','notices','examinations','library')),
  version integer NOT NULL CHECK (version >= 1),
  choice text NOT NULL CHECK (choice IN ('replace','integrate','overlay','not_now')),
  current_system text CHECK (length(btrim(current_system)) BETWEEN 1 AND 120),
  owner_id text NOT NULL REFERENCES "user",
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  decided_by text NOT NULL REFERENCES "user",
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,area,version)
);
CREATE INDEX adoption_decision_owner ON adoption_decision (institution_id,owner_id) WHERE confirmed_at IS NULL;
GRANT SELECT, INSERT ON adoption_decision TO nexus_app;
GRANT UPDATE (confirmed_at) ON adoption_decision TO nexus_app;
