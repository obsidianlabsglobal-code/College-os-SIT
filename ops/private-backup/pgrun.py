#!/usr/bin/env python3
"""pgrun.py VARIABLE command...  Runs a PostgreSQL command against the connection string in that environment variable.

The parts reach the command through libpq's own environment variables, so nothing secret is on a command line or in a file.
Outside this machine it always uses the direct host (a pooler cannot hold one snapshot) and checks the server's certificate."""
import os
import sys
from urllib.parse import unquote, urlsplit

value = os.environ.get(sys.argv[1], "").strip()
# Neon's Connect box can copy a whole psql command: psql 'postgresql://...'
if value.startswith("psql "):
    value = value[5:].strip()
value = value.strip("'\"")
try:
    url = urlsplit(value)
    port = url.port or 5432
except ValueError:
    url, port = None, 0
if not url or url.scheme not in ("postgres", "postgresql") or not url.hostname or not url.username or not url.password or len(url.path) < 2 or "*" in url.password:
    sys.exit(f"{sys.argv[1]} is not a whole connection string. In Neon press Connect, show the password, then Copy snippet.")
local = url.hostname in ("127.0.0.1", "localhost")
host = url.hostname if local else url.hostname.replace("-pooler.", ".", 1)
env = {k: v for k, v in os.environ.items() if not k.startswith("PG") and k not in ("SOURCE_URL", "TARGET_URL", "COPY_KEY")}
env.update(PGHOST=host, PGPORT=str(port), PGUSER=unquote(url.username), PGPASSWORD=unquote(url.password), PGDATABASE=unquote(url.path[1:]),
           PGAPPNAME="college-os-copy", PGCONNECT_TIMEOUT="30", PGSSLMODE="disable" if local else "verify-full")
if not local:
    env["PGSSLROOTCERT"] = "system"
os.execvpe(sys.argv[2], sys.argv[2:], env)
