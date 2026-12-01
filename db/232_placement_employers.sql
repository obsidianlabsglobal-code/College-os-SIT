-- AD-028: employer records for the placement office. The office keeps employers (fictional companies, not accounts) with
-- contact details only the office reads, and links each placement drive to one employer. Outcomes per employer are counted
-- from office-recorded placement outcomes on its drives. NEXUS sends nothing to employers.
CREATE TABLE placement_employer (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 140),
  sector text NOT NULL CHECK (length(btrim(sector)) BETWEEN 1 AND 80),
  contact_name text NOT NULL CHECK (length(btrim(contact_name)) BETWEEN 1 AND 120),
  contact_email text NOT NULL CHECK (length(contact_email) <= 200 AND contact_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  contact_phone text CHECK (contact_phone IS NULL OR contact_phone ~ '^\+?[0-9 ]{7,16}$'),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  archived_at timestamptz,
  PRIMARY KEY (institution_id,id)
);
CREATE UNIQUE INDEX placement_employer_name ON placement_employer (institution_id,lower(btrim(name))) WHERE archived_at IS NULL;
CREATE TABLE placement_drive_employer (
  institution_id uuid NOT NULL,
  listing_id uuid NOT NULL,
  employer_id uuid NOT NULL,
  linked_by text NOT NULL REFERENCES "user",
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,listing_id),
  FOREIGN KEY (institution_id,listing_id) REFERENCES opportunity_listing,
  FOREIGN KEY (institution_id,employer_id) REFERENCES placement_employer
);
CREATE INDEX placement_drive_employer_employer ON placement_drive_employer (institution_id,employer_id);
GRANT SELECT, INSERT ON placement_employer, placement_drive_employer TO nexus_app;
GRANT UPDATE (sector,contact_name,contact_email,contact_phone,archived_at) ON placement_employer TO nexus_app;
GRANT UPDATE (employer_id,linked_by,linked_at) ON placement_drive_employer TO nexus_app;
