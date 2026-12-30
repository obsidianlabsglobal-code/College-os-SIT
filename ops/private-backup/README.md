# Daily copies of College OS

Every night (about 1:37 AM in India, sometimes later) a run takes one copy of the College OS database, locks it with a key, opens the locked copy again in a throwaway database, compares every row, and keeps it here for 30 days. The live database is only read.

- **Where the copies are:** Actions, a green run, Artifacts at the bottom, `college-os-copy`.
- **When a copy fails:** an issue is opened here and GitHub mails the owner. If a run never starts, nothing can mail you, so look for a missing day now and then.
- **The key:** the copies open only with `COPY_KEY`. GitHub never shows a saved secret again, so keep your own copy of the key. Without it, no copy here can be opened.
- **Keep this repository private.** The run stops itself if it is public.

## Bringing the records back

Never put a copy over the live database. Put it into a new, empty one, look at it, then point the app at it.

1. Download `college-os-copy` from the run you want and unzip it.
2. Make a new, empty database (in Neon: a new project).
3. On a computer with Bash, Python 3, GnuPG and the PostgreSQL 18 tools, set `TARGET_URL` (the new database) and `COPY_KEY` in the shell, then run `./restore.sh <file.copy>`. It says that all tables hold exactly the same rows, or what is wrong.
4. Point the app at the new database and deploy: the deploy gives the app's own logins their passwords and runs any newer updates.
5. Carry out again every deletion that was approved after the copy was taken.

The scripts come from `ops/private-backup` in the College OS code, where they are tested on made-up data.
