INSERT INTO club_template (id,category_id,label) VALUES
 ('academic-community','academic','Academic community'),
 ('faculty-club','faculty','Faculty club'),
 ('entrepreneurship-cell','enterprise','Entrepreneurship cell'),
 ('professional-chapter','enterprise','Professional chapter');

ALTER TABLE club_proposal ADD COLUMN affiliation text;
ALTER TABLE club_proposal ADD CONSTRAINT club_professional_affiliation CHECK (
  (template_id IS NOT DISTINCT FROM 'professional-chapter' AND affiliation IS NOT NULL AND char_length(btrim(affiliation)) BETWEEN 1 AND 160)
  OR (template_id IS DISTINCT FROM 'professional-chapter' AND affiliation IS NULL)
);
ALTER TABLE club_proposal ADD CONSTRAINT club_faculty_audience CHECK (template_id IS DISTINCT FROM 'faculty-club' OR audience='faculty');
GRANT UPDATE (affiliation) ON club_proposal TO nexus_app;
