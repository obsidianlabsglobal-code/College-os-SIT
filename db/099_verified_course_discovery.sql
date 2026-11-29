-- CR-003, CR-004: verified course sources use the existing opportunities directory.
ALTER TABLE opportunity_listing DROP CONSTRAINT opportunity_listing_kind_check,
  ADD CONSTRAINT opportunity_listing_kind_check CHECK (kind IN
    ('internship','scholarship','competition','job','placement','hackathon','fellowship','research','course')),
  ADD COLUMN course_provider text CHECK (course_provider IN ('nptel','swayam','other')),
  ADD CONSTRAINT opportunity_course_provider CHECK ((kind = 'course') = (course_provider IS NOT NULL));
CREATE INDEX opportunity_course_provider_open ON opportunity_listing (institution_id,course_provider,deadline,id)
  WHERE kind='course' AND withdrawn_at IS NULL;
