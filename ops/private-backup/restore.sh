#!/usr/bin/env bash
# Opens a copy with COPY_KEY and puts it into the EMPTY database in TARGET_URL, then checks that every row of every table is there.
# It stops if the target already holds any table, so it can never write over a database in use.
#   TARGET_URL=... COPY_KEY=... ./restore.sh <file.copy>
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd); copy=$(realpath "$1")
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT; cd "$work"
sql() { python3 "$here/pgrun.py" TARGET_URL psql --no-psqlrc --quiet --no-password --no-align --tuples-only --set=ON_ERROR_STOP=1 "$@"; }

gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-fd 3 --decrypt --output copy.tar "$copy" 3<<<"$COPY_KEY" 2>/dev/null \
  || { echo "The copy did not open: the key is wrong or the file is damaged." >&2; exit 1; }
tar -xf copy.tar
used=$(sql --command="SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\_%'")
[[ $used == 0 ]] || { echo "The target database is not empty. Nothing was changed." >&2; exit 1; }
# Permissions in the copy name these roles. They are made without a login; the app's own setup gives them one.
while read -r role; do
  sql --set=role="$role" <<<"SELECT format('CREATE ROLE %I NOLOGIN', :'role') WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=:'role') \gexec"
done < roles.txt
# Neon's server gives its own role default permissions. No other owner may set those, and the app does not use them.
pg_restore --list database.dump | grep -v 'DEFAULT ACL .* cloud_admin$' > list.txt
python3 "$here/pgrun.py" TARGET_URL bash -c 'pg_restore --use-list=list.txt --no-owner --exit-on-error --single-transaction --no-password --dbname="$PGDATABASE" database.dump'
sql --file="$here/fingerprint.sql" > restored.txt
if ! cmp -s fingerprint.txt restored.txt; then
  echo "The copy opened, but $(comm -3 <(sort fingerprint.txt) <(sort restored.txt) | sed 's/^\t//' | cut -d'|' -f1 | sort -u | wc -l) tables differ from the original." >&2; exit 1
fi
echo "The copy opened: all $(wc -l < restored.txt) tables hold exactly the same rows."
