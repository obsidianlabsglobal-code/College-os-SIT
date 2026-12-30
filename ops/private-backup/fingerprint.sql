-- One line for every table: its name, its number of rows, and a sum over the rows' hashes. The same rows give the same line in any order.
SET TIME ZONE 'UTC'; SET datestyle='ISO, YMD'; SET intervalstyle='iso_8601'; SET bytea_output='hex'; SET extra_float_digits=1; SET row_security=off;
SELECT format($q$SELECT %L, count(*), coalesce(sum(('x'||left(h,16))::bit(64)::bigint),0), coalesce(sum(('x'||right(h,16))::bit(64)::bigint),0) FROM (SELECT md5(_row_::text) AS h FROM %I.%I _row_) hashed$q$,
  n.nspname||'.'||c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind='r' AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\_%'
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C" \gexec
