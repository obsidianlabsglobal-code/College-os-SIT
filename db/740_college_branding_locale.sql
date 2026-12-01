-- ID-011: the college's own logo and its date and number format.
-- The logo is a small PNG, JPEG or WebP picture (never SVG) kept in the database like other private files and served
-- only to the college's own signed-in members. The format (locale) is the college's default for dates, times and
-- numbers; the words on screen stay in English. A member's own choice in Settings (SL-010) still wins; a member who has
-- not chosen one follows the college. Until now every saved preference row carried 'en-IN' whether or not the member
-- picked it, so those rows now follow the college (which also starts at en-IN, so nothing renders differently).
ALTER TABLE institution_profile
  ADD COLUMN locale text NOT NULL DEFAULT 'en-IN' CHECK (locale IN ('en-IN','en-GB','en-US','kn-IN'));
GRANT UPDATE (locale) ON institution_profile TO nexus_app;

CREATE TABLE institution_logo (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  mime text NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 262144),
  width integer NOT NULL CHECK (width BETWEEN 32 AND 2048),
  height integer NOT NULL CHECK (height BETWEEN 32 AND 2048),
  uploaded_by text NOT NULL REFERENCES "user"(id),
  uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON institution_logo TO nexus_app;

ALTER TABLE account_preference ALTER COLUMN locale DROP NOT NULL, ALTER COLUMN locale DROP DEFAULT;
UPDATE account_preference SET locale = NULL WHERE locale = 'en-IN';
