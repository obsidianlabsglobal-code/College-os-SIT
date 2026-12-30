#!/usr/bin/env bash
# Takes one encrypted copy of the database in SOURCE_URL, locked with COPY_KEY, into the folder given. Reads only: it never changes the source.
#   SOURCE_URL=... COPY_KEY=... ./copy.sh <folder>
# It prints sizes and counts only. Never add `set -x`.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd); mkdir -p "$1"; out=$(cd "$1" && pwd)
[[ ${#COPY_KEY} -ge 32 ]] || { echo "COPY_KEY must have at least 32 characters." >&2; exit 1; }
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT; cd "$work"

python3 "$here/pgrun.py" SOURCE_URL psql --no-psqlrc --quiet --no-password --set=here="$here" --file="$here/take.sql"
[[ -e dumped && -s fingerprint.txt ]] || { echo "The database could not be copied." >&2; exit 1; }
name="college-os-$(date -u +%Y-%m-%d-%H%M).copy"
tar -cf copy.tar database.dump fingerprint.txt roles.txt
gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 --output "$out/$name" copy.tar 3<<<"$COPY_KEY"
echo "Copied $(wc -l < fingerprint.txt) tables into $name ($(stat -c %s "$out/$name") bytes, locked)."
