-- An agreed deletion takes exactly this person's rows (db/…_185_erasure.sql), found by an independent review:
-- 1. A name was looked for as letters anywhere, so deleting "Arti" also took every student's alert about "Artificial Intelligence" away, and
--    one person's email emptied the whole uploaded list they stood in. Now whole words, and only the lines that are theirs.
-- 2. A sign-in code waiting for them is kept under "sign-in-otp-" and their email, and the count of wrong codes under the email and two words
--    more. Both stayed behind with the email in them.
-- 3. A person of two colleges who was deleted in both kept their name and email for ever, because each college only saw the other's old place.
-- The letters are looked for first because that is quick over a million alerts; the words only where the letters are.
-- Additive: no table changes, and the build before the tool never reads these.
CREATE FUNCTION public.erasure_says(p_text text,p_name text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN length(btrim(p_name))>3 AND strpos(lower(p_text),lower(btrim(p_name)))>0
    THEN p_text ~* ('(^|[^[:alnum:]])'||regexp_replace(btrim(p_name),'([^[:alnum:][:space:]])','\\\1','g')||'($|[^[:alnum:]])') ELSE false END;
$$;
REVOKE ALL ON FUNCTION public.erasure_says(text,text) FROM PUBLIC;

UPDATE erasure_rule SET condition='t.institution_id=$1 AND strpos(lower(t.title),lower($5))>0 AND public.erasure_says(t.title,$5)' WHERE table_name='notification' AND key='title';
UPDATE erasure_rule SET condition='t.institution_id=$1 AND strpos(lower(t.title||'' ''||t.body),lower($5))>0 AND public.erasure_says(t.title||'' ''||t.body,$5)' WHERE table_name='push_message' AND key='body';
UPDATE erasure_rule SET condition='t.institution_id=$1 AND public.erasure_says(array_to_string(t.import_notes,chr(10)),$5)',
  change='import_notes=ARRAY(SELECT x.n FROM unnest(t.import_notes) WITH ORDINALITY AS x(n,at) WHERE NOT public.erasure_says(x.n,$5) ORDER BY x.at)' WHERE table_name='transport_bus' AND key='import_notes';
UPDATE erasure_rule SET condition='t.institution_id=$1 AND strpos(lower(t.rows::text),''"''||$3||''"'')>0',
  change='rows=(SELECT coalesce(jsonb_agg(x.line ORDER BY x.at),''[]''::jsonb) FROM jsonb_array_elements(CASE jsonb_typeof(t.rows) WHEN ''array'' THEN t.rows ELSE jsonb_build_array(t.rows) END) WITH ORDINALITY AS x(line,at) WHERE strpos(lower(x.line::text),''"''||$3||''"'')=0)'
  WHERE table_name='roster_import' AND key='rows';
UPDATE erasure_rule SET condition='lower(t.identifier) IN ($3,''sign-in-otp-''||$3) OR t.value=$2' WHERE table_name='verification' AND key='identifier';
UPDATE erasure_rule SET condition='lower(t.email) IN ($3,$3||'' password code'',$3||'' second step'')' WHERE table_name='sign_in_lock' AND key='email';

-- The sign-in account is used somewhere else, so only this college's records go. A college that already carried out this person's deletion
-- and where they have no place now does not use it any more.
CREATE OR REPLACE FUNCTION public.erasure_elsewhere(p_institution uuid,p_account text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH gone AS (SELECT r.institution_id FROM erasure e JOIN deletion_request r ON (r.institution_id,r.id)=(e.institution_id,e.request_id) WHERE r.account_id=p_account AND e.done_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=r.institution_id AND m.account_id=p_account AND m.ended_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM signup_request s WHERE s.institution_id=r.institution_id AND s.account_id=p_account AND s.created_at>e.done_at))
  SELECT EXISTS (SELECT 1 FROM membership m WHERE m.account_id=p_account AND m.institution_id<>p_institution AND m.institution_id NOT IN (SELECT institution_id FROM gone))
    OR EXISTS (SELECT 1 FROM guardian_link g WHERE g.guardian_id=p_account AND g.institution_id<>p_institution)
    OR EXISTS (SELECT 1 FROM signup_request s WHERE s.account_id=p_account AND s.institution_id<>p_institution AND s.institution_id NOT IN (SELECT institution_id FROM gone));
$$;
