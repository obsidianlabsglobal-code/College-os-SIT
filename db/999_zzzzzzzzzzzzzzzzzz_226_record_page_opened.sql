-- The one-page student record (app/mentoring/record) has a word of its own in the log of opened records, so the student reads "Your one-page
-- record" and one opening is one line. Additive: every word allowed before stays allowed, and the previous build never writes the new one.
ALTER TABLE record_access DROP CONSTRAINT record_access_what_check;
ALTER TABLE record_access ADD CONSTRAINT record_access_what_check
  CHECK (what IN ('details','list','marks','attendance','fees','case','support','mentoring','file','application','appraisal','record'));
