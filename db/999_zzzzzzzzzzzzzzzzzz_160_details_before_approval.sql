-- What a student's record said before an approval changed it (USN, semester, phone), so taking the approval back within its minutes also brings
-- that back (lib/student-admission.ts). '{}': there was no record. Null: approved before this file or by the older build, or nothing to bring back.
ALTER TABLE signup_request ADD COLUMN details_before jsonb;
GRANT UPDATE (details_before) ON signup_request TO nexus_app;
