-- LE-017: an approved accreditation criteria catalogue. The office proposes a criterion (framework, code, title,
-- description, and whether it applies to the institution as a whole or to each department); the principal approves it or
-- returns it with a reason, and later retires an approved criterion with a reason. New evidence cites an approved, current
-- criterion; evidence recorded before the catalogue keeps its free-text criterion and is shown as not yet catalogued until
-- the office files it under an approved criterion.
CREATE TABLE accreditation_criterion (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  framework text NOT NULL CHECK (length(btrim(framework)) BETWEEN 1 AND 80),
  code text NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 20),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1000),
  applicability text NOT NULL CHECK (applicability IN ('institution','department')),
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','returned','retired')),
  proposed_by text NOT NULL REFERENCES "user",
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  retired_by text REFERENCES "user",
  retired_at timestamptz,
  retire_reason text CHECK (retire_reason IS NULL OR length(btrim(retire_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  CHECK ((state = 'proposed') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (state <> 'returned' OR decision_reason IS NOT NULL),
  CHECK ((state = 'retired') = (retired_by IS NOT NULL AND retired_at IS NOT NULL AND retire_reason IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> proposed_by)
);
-- One live entry per framework and code; a returned or retired code can be proposed again.
CREATE UNIQUE INDEX accreditation_criterion_live_code ON accreditation_criterion (institution_id,lower(btrim(framework)),lower(btrim(code)))
  WHERE state IN ('proposed','approved');

ALTER TABLE accreditation_evidence ADD COLUMN criterion_id uuid,
  ADD FOREIGN KEY (institution_id,criterion_id) REFERENCES accreditation_criterion;
CREATE UNIQUE INDEX accreditation_evidence_live_catalogued ON accreditation_evidence (institution_id,criterion_id,source_kind,source_id)
  WHERE state <> 'returned' AND criterion_id IS NOT NULL;

GRANT SELECT, INSERT ON accreditation_criterion TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason,retired_by,retired_at,retire_reason) ON accreditation_criterion TO nexus_app;
-- The office files evidence recorded before the catalogue under an approved criterion, once.
GRANT UPDATE (criterion_id) ON accreditation_evidence TO nexus_app;
