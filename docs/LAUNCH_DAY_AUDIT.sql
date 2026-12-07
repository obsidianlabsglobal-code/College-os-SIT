-- Launch-day audit for the real College OS database. READ ONLY: every statement is a SELECT and returns counts only
-- (no names, emails, USNs or phone numbers). Paste into the Neon SQL editor and send back the results.
-- "Today" is the India day (Asia/Kolkata).
WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS d)
SELECT 'accounts created today' AS metric, count(*)::text AS value FROM "user", today WHERE ("createdAt" AT TIME ZONE 'Asia/Kolkata')::date = today.d
UNION ALL SELECT 'accounts total', count(*)::text FROM "user"
UNION ALL SELECT 'active memberships: ' || role, count(*)::text FROM membership WHERE ended_at IS NULL GROUP BY role
UNION ALL SELECT 'student join requests: ' || state, count(*)::text FROM signup_request GROUP BY state
UNION ALL SELECT 'staff join requests: ' || role || ' ' || state, count(*)::text FROM staff_join_request GROUP BY role, state
UNION ALL SELECT 'oldest pending student request (hours)', coalesce(round(extract(epoch FROM now() - min(created_at)) / 3600, 1)::text, 'none') FROM signup_request WHERE state = 'pending'
UNION ALL SELECT 'students on roster: ' || s.name, count(DISTINCT r.account_id)::text
  FROM roster r JOIN offering o ON (o.institution_id, o.id) = (r.institution_id, r.offering_id) JOIN section s ON (s.institution_id, s.id) = (o.institution_id, o.section_id)
  WHERE r.role = 'student' GROUP BY s.name
UNION ALL SELECT 'student join requests by class: ' || s.name || ' ' || q.state, count(*)::text
  FROM signup_request q JOIN section s ON (s.institution_id, s.id) = (q.institution_id, q.section_id) GROUP BY s.name, q.state
UNION ALL SELECT 'class sessions: ' || state, count(*)::text FROM class_session GROUP BY state
UNION ALL SELECT 'class sessions held today', count(*)::text FROM class_session, today WHERE (lower(slot) AT TIME ZONE 'Asia/Kolkata')::date = today.d
UNION ALL SELECT 'attendance marks: ' || status, count(*)::text FROM class_attendance_mark GROUP BY status
UNION ALL SELECT 'sign-in codes sent: ' || period || ' ' || starts, (sign_in)::text || ' sign-in, ' || staff::text || ' staff' FROM mail_quota WHERE starts >= (now() AT TIME ZONE 'UTC')::date - 7
UNION ALL SELECT 'sign-in sessions started today', count(*)::text FROM "session", today WHERE ("createdAt" AT TIME ZONE 'Asia/Kolkata')::date = today.d
UNION ALL SELECT 'courses (subjects) in the catalog', count(*)::text FROM course
UNION ALL SELECT 'offerings (subject x class x term)', count(*)::text FROM offering
UNION ALL SELECT 'notices published', count(*)::text FROM notice WHERE published_at IS NOT NULL
ORDER BY 1;
