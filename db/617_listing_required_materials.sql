-- CR-010 / CR-015: materials the office publishes as required for a listing. Tracking a listing copies them into the
-- student's private checklist; a required item cannot be removed and must be ready before the application is submitted.
CREATE TABLE opportunity_required_material (
  institution_id uuid NOT NULL,
  listing_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 10),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 160),
  PRIMARY KEY (institution_id,listing_id,id),
  UNIQUE (institution_id,listing_id,position),
  FOREIGN KEY (institution_id,listing_id) REFERENCES opportunity_listing ON DELETE CASCADE
);
GRANT SELECT, INSERT ON opportunity_required_material TO nexus_app;

ALTER TABLE application_material ADD COLUMN requirement_id uuid;
ALTER TABLE application_material ADD CONSTRAINT application_material_requirement_fk
  FOREIGN KEY (institution_id,listing_id,requirement_id) REFERENCES opportunity_required_material (institution_id,listing_id,id) ON DELETE CASCADE;
CREATE UNIQUE INDEX application_material_requirement_once ON application_material (institution_id,listing_id,student_id,requirement_id)
  WHERE requirement_id IS NOT NULL;
