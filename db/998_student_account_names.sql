-- 9 Dec: students who signed in by email code and were approved kept a blank account name, so teachers saw rows with no
-- name on the attendance roll. Give each such account the name its owner typed on their most recent approved join request.
-- Only blank names (or ones that are just the email address) change; a name someone has set is left as it is.
UPDATE "user" u SET name = sr.name, "updatedAt" = now()
FROM (SELECT DISTINCT ON (account_id) account_id, name FROM signup_request WHERE state = 'approved'
      ORDER BY account_id, decided_at DESC NULLS LAST, created_at DESC) sr
WHERE u.id = sr.account_id AND (u.name IS NULL OR btrim(u.name) = '' OR lower(u.name) = lower(u.email));
