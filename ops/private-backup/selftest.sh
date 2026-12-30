#!/usr/bin/env bash
# Proves the scripts on a database of made-up data: SOURCE_URL is that database. ADMIN_URL is the superuser of another empty server on
# this machine, as a copy is opened somewhere new. There it is opened by an owner without superuser rights, as on Neon.
#   SOURCE_URL=... ADMIN_URL=... ./selftest.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); work=$(mktemp -d)
secret() { python3 -c 'import sys,urllib.parse as u;print(u.urlsplit(sys.argv[1]).password)' "$1"; }
password=$(secret "$SOURCE_URL"); admin_password=$(secret "$ADMIN_URL"); base="postgresql://copy_owner:owner-of-the-copy@${ADMIN_URL#*@}"; base=${base%/*}
export COPY_KEY; COPY_KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
admin() { python3 "$here/pgrun.py" ADMIN_URL psql -XqtA -v ON_ERROR_STOP=1 "$@"; }
source_() { python3 "$here/pgrun.py" SOURCE_URL psql -XqtA -v ON_ERROR_STOP=1 "$@"; }
admin -c "DROP ROLE IF EXISTS copy_owner" -c "CREATE ROLE copy_owner LOGIN CREATEROLE CREATEDB PASSWORD 'owner-of-the-copy'"
# What Neon adds to every database of its own.
source_ -c "DO \$\$ BEGIN CREATE ROLE cloud_admin; CREATE ROLE neon_superuser; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$" \
  -c "ALTER DEFAULT PRIVILEGES FOR ROLE cloud_admin IN SCHEMA public GRANT ALL ON TABLES TO neon_superuser WITH GRANT OPTION"
names=(); fresh() { names+=("$1"); admin -c "CREATE DATABASE $1 OWNER copy_owner TEMPLATE template0"; }
clean() { local n; for n in "${names[@]}"; do admin -c "DROP DATABASE IF EXISTS $n WITH (FORCE)" || true; done; rm -rf "$work"; }
trap clean EXIT
fails() { local want=$1; shift; if "$@" > "$work/out" 2>&1; then echo "Should have failed: $want"; exit 1; fi; grep -q "$want" "$work/out" || { echo "Wrong failure, wanted: $want"; cat "$work/out"; exit 1; }; cat "$work/out" >> "$work/all"; echo "ok  refused: ${want//\\|/ or }"; }
id=copytest_$$

"$here/copy.sh" "$work/copies" 2>&1 | tee -a "$work/all"; copy=$(ls "$work"/copies/*.copy)
grep -aq "PGDMP\|institution" "$copy" && { echo "The copy is readable without the key"; exit 1; }; echo "ok  nothing in the copy can be read without the key"
fresh "${id}_a"; export TARGET_URL="$base/${id}_a"
fails "the key is wrong" env COPY_KEY="$(printf 'f%.0s' {1..64})" "$here/restore.sh" "$copy"
cp "$copy" "$work/damaged.copy"; printf 'xxxx' | dd of="$work/damaged.copy" bs=1 seek=$(( $(stat -c %s "$copy") / 2 )) conv=notrunc status=none
fails "file is damaged" "$here/restore.sh" "$work/damaged.copy"
"$here/restore.sh" "$copy" 2>&1 | tee -a "$work/all"; echo "ok  the copy opens in an empty database"
rights="SELECT count(*), md5(string_agg(r||t||p, ',' ORDER BY r, t, p)) FROM (SELECT grantee::text COLLATE \"C\" r, table_schema||'.'||table_name COLLATE \"C\" t, privilege_type::text COLLATE \"C\" p FROM information_schema.role_table_grants WHERE grantee IN ('nexus_app','nexus_worker')) g"
[[ $(source_ -c "$rights") == "$(python3 "$here/pgrun.py" TARGET_URL psql -XqtA -c "$rights")" && $(source_ -c "$rights") != 0* ]] || { echo "The app's rights differ in the restored database"; exit 1; }
echo "ok  the app's own rights are the same in the restored database"
fails "not empty" "$here/restore.sh" "$copy"
# A copy whose rows are not the ones that were there: change one value in the list of fingerprints and lock it again.
mkdir "$work/t"; (cd "$work/t"; gpg --batch -q --no-symkey-cache --pinentry-mode loopback --passphrase-fd 3 -d "$copy" 3<<<"$COPY_KEY" | tar -x
  sed -i '1s/$/9/' fingerprint.txt; tar -cf t.tar database.dump fingerprint.txt roles.txt
  gpg --batch -q --no-symkey-cache --pinentry-mode loopback --passphrase-fd 3 -c --cipher-algo AES256 -o ../changed.copy t.tar 3<<<"$COPY_KEY")
fresh "${id}_b"; TARGET_URL="$base/${id}_b" fails "1 tables differ" "$here/restore.sh" "$work/changed.copy"
fails "whole connection string" env SOURCE_URL='postgresql://owner:****@ep-x.neon.tech/db' "$here/copy.sh" "$work/none"
fails "at least 32" env COPY_KEY=short "$here/copy.sh" "$work/none"
fails "could not\|refused\|failed" env SOURCE_URL="postgresql://owner:$password@127.0.0.1:1/none" "$here/copy.sh" "$work/none"
if ls "$work"/none/* >/dev/null 2>&1; then echo "A failed copy left a file"; exit 1; fi; echo "ok  a failed copy leaves no file"
if grep -qF -e "$COPY_KEY" -e "$password" -e "$admin_password" "$work/all"; then echo "A secret was printed"; exit 1; fi; echo "ok  no key or password is printed"
echo "All checks passed."
