INSERT INTO club_template (id,category_id,label) VALUES
 ('cultural-society','creative','Cultural society'),
 ('creative-club','creative','Creative club'),
 ('department-association','academic','Department association');

ALTER TABLE club_event ADD COLUMN activity_kind text NOT NULL DEFAULT 'general'
  CHECK (activity_kind IN ('general','performance','production','sports'));
