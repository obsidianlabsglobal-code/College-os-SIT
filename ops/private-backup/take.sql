-- The fingerprint and the dump come from one read-only snapshot, so people can go on using the app meanwhile.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
SET statement_timeout=0; SET idle_in_transaction_session_timeout=0;
BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY;
SELECT pg_export_snapshot() AS snapshot \gset
\setenv SNAPSHOT :snapshot
\o roles.txt
SELECT rolname FROM pg_roles WHERE rolname NOT LIKE 'pg\_%' ORDER BY 1;
\o fingerprint.txt
\i :here/fingerprint.sql
\o
-- Neon's own extensions belong to its server and exist nowhere else (pg_dump 17 and newer can leave them out).
\! pg_dump --format=custom --no-password $(pg_dump --help | grep -q exclude-extension && echo '--exclude-extension=neon*') --snapshot="$SNAPSHOT" --file=database.dump && touch dumped
COMMIT;
