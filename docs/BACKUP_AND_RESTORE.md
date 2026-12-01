# Backup and restore

How NEXUS data is backed up, how long backups are kept, who may restore, and the restore drill (ID-010). It sits beside `docs/PRIVACY_RETENTION.md` (how long live records are kept) and `docs/DEPLOYMENT.md` (hosting).

**Status.** The backup and the restore drill are scripted (`scripts/backup.ts`, `scripts/restore-drill.ts`) and tested on this machine against a fictional database (`tests/backup-restore.test.ts`). No hosted deployment exists yet, so nothing is scheduled, no copy is kept off-site, and the hosting provider's own backups have not been switched on or restored. Those steps are listed at the end. Until the college gives written permission, every backup holds fictional data only.

## What is backed up

| Part | Backed up? | How |
| --- | --- | --- |
| The PostgreSQL database (all colleges, all records, the migration ledger) | Yes | `scripts/backup.ts`, and the provider's own backups once hosted |
| Private files: assignment and submission files, case evidence, partnership documents, faculty group files, research outputs, college logos, driver photos | Yes, inside the database | They are stored in the database (`bytea` columns), never on a disk or in a file store, so the same dump holds them |
| Secrets (database logins, `BETTER_AUTH_SECRET`, push keys, provider keys) | No | They live in the hosting settings and the team's secret manager. Never put them in a backup |
| Application code and migrations | No | Git holds them. Restore with the code of the revision that was running |

The web app (Vercel, or the free Render service in `render.yaml`) keeps no data of its own. Its `DATABASE_URL` points at the managed database.

## What a backup is

`scripts/backup.ts` writes two files to a folder the operator names:

- `<database>-<UTC time>.dump`: a PostgreSQL custom-format dump of the migration-target database, for example `nexus-20261201T033403.922Z.dump`.
- `<file>.manifest.json`: the dump's SHA-256 and size, the database name, server and `pg_dump` versions, the migration ledger (names and checksums), and the row count of every table. It holds no personal data and no connection details.

The counts, the ledger and the dump are read from one database snapshot, so the manifest describes exactly what the dump holds. Both files are created readable by their owner only (mode 600), in a folder only the owner can open. They are ignored by Git. A backup holds the same personal data as the live database, so handle it with the same care.

## How often and how long

Planned for the hosted pilot. None of this runs yet.

| Backup | How often | Kept for |
| --- | --- | --- |
| Provider's automatic backup, with point-in-time recovery where the plan has it | Daily (continuous for point-in-time recovery) | 7 days |
| NEXUS dump (`scripts/backup.ts`), copied off-site | Daily | 14 days |
| Weekly NEXUS dump (the Sunday daily) | Weekly | 5 weeks (35 days) |
| Dump before each release that runs a migration | Each such release | Until the next one, and never more than 35 days |

**No backup is kept longer than 35 days.** After that it is deleted from every store, off-site copies included. Longer keeping needs the college's written agreement and a change to this table.

### Per record class

A backup is a copy of the database at one moment, so it still holds rows that the live database later deletes. The 35-day limit bounds how long they survive:

| Record class | Kept live (`PRIVACY_RETENTION.md`) | Gone from every backup by |
| --- | --- | --- |
| Development mailbox | 1 day | 36 days after it was written |
| Sign-in code request times | 7 days | 42 days |
| Phone alert messages | 7 days, or the college's own period (1 to 30 days) | the college's period + 35 days |
| Failed sign-in records | 30 days | 65 days |
| Recent searches | 90 days, or the college's own period (7 to 180 days) | the college's period + 35 days |
| Transport positions | 7 days (transport work; see `DEPLOYMENT.md`) | 42 days |
| Kept records: academic records, audit log, consent records, cases, transport boarding and incidents | Kept | Kept, like the live database. No backup copy is older than 35 days |
| Anything removed by an approved deletion request, or a college that leaves | Removed when approved | 35 days after removal |

So deleted or expired personal data never survives in a backup for more than 35 days after it left the live database.

### After any restore

A restored database holds rows that were deleted after the backup was taken. Before anyone uses it:

1. Run the worker once (`node --import tsx scripts/worker.ts --once` with `WORKER_DATABASE_URL`). The retention clean-up is due straight away, because its schedule comes from the backup, and it deletes everything past its period.
2. Re-apply every deletion approved after the backup's time. Keep a register of approved deletions (date, record, who approved) outside the database for this. No deletion tool exists yet, so these are done by hand with a second person checking.

## Who may restore

- **Restore drill** (scratch database, dropped at the end): the operator who holds the migration login for that environment. Record each drill in the ledger.
- **Restore into service** (replacing the live database or pointing the app at a restored one): only with the founder's approval and, once real data is held, the college's named contact. Two people take part: one restores, one checks. Record the backup file and SHA-256, the time taken and the data-loss window in the ledger, and tell the affected people what was lost through the college contact (see "Rolling back" in `DEPLOYMENT.md`).
- Restore into a separate database first, check it with the drill's checks, then switch the app. Never restore over the live database in place.

## Encryption at rest

- The provider's backups must be encrypted at rest. Confirm this in the plan before real data.
- Encrypt every dump before it leaves the machine that made it. Hold the key in the team's secret manager, apart from the store's own login. The off-site store must also encrypt at rest and allow only the backup operator.
- Never keep dumps of real data on a laptop, in Git, in chat or in email. Delete local copies once the off-site copy is checked.

## Running a backup

```sh
npx tsx scripts/backup.ts --out <folder>
```

It backs up the database in `MIGRATION_DATABASE_URL`, checked exactly like `npm run db:migrate`: a database on this machine, or a remote one that matches `NEXUS_MIGRATION_TARGET` with `sslmode=verify-full`. Use a direct or session connection, not a transaction pooler, because the snapshot is held for the whole dump.

`pg_dump` must be the same major version as the server, or newer. Set `NEXUS_PG_BIN` to the folder with the right client tools when the ones on the path are older; the script refuses and says so otherwise. The tools are run with an argument list, not a shell. The password reaches them through the environment, never the command line, and no output shows it.

## Restore drill

```sh
npx tsx scripts/restore-drill.ts --dump <folder>/<file>.dump
```

Run it from a checkout of the revision that made the backup. It:

1. Checks the dump's SHA-256 and size against its manifest. A changed byte stops it here, before any database is created.
2. Creates a **new** scratch database, named `nexus_restore_drill_<time>_<random>` (or `--database <name>`). It refuses the live database names (from `MIGRATION_DATABASE_URL`, `DATABASE_URL`, `WORKER_DATABASE_URL` and the manifest), `postgres` and the templates, and any database that already exists.
3. Restores the dump into it in one transaction (`pg_restore --single-transaction --exit-on-error --no-owner`).
4. Verifies the restored database:
   - the migration ledger matches the `db/` files (names and checksums) and the manifest;
   - every table's row count matches the manifest, and no table is missing or extra;
   - college integrity: no row names a college that does not exist, every link that carries `institution_id` points at a row in the same college, and no such link was left unvalidated.
5. Drops the scratch database, whatever the result. It exits with 1 and lists each problem when a check fails.

The scratch database goes on the migration server by default. To use another server, set `NEXUS_RESTORE_DATABASE_URL`. A server not on this machine also needs `NEXUS_RESTORE_TARGET`, the password-free URI checked like the other targets in `DEPLOYMENT.md`, and `sslmode=verify-full`.

Run the drill after the first backup of each environment, monthly, and after any change to the database setup or these scripts. Record the backup file, SHA-256, duration and result in the ledger.

### Tested locally

`tests/backup-restore.test.ts` runs both scripts end to end against a fictional database. It checks the file name, the archive header, the file modes, the manifest's SHA-256, ledger and counts, and that no password is printed. It restores into a scratch database and confirms it was dropped. It confirms refusals of the live name, an existing database, and servers that are not approved. It confirms that the drill catches a changed byte, a dump that does not match its manifest's rows, and a ledger that differs from `db/`, and that the college check finds cross-college rows. `pg_dump` cannot read a newer server, so when the installed tools are older than the test server (here, PostgreSQL 16 tools and a PostgreSQL 18 server), the test builds a throwaway fictional database with the PostgreSQL server of the tools' own version, runs the migrations and the fictional seed into it, and removes it afterwards. It skips only when the client tools, or a server to match them, are missing.

## Scheduled on free hosting (written, not yet run)

`.github/workflows/backup-daily.yml` runs the storage check, `scripts/backup.ts` and the restore drill every day against the hosted database once its repository secrets exist (`docs/DEPLOY_FREE.md`, step 6). Until then it does nothing. It never uploads an unencrypted dump: the repository is public, so its logs and artifacts are not private. With `NEXUS_BACKUP_ENCRYPTION_KEY` set, the encrypted dump and manifest are kept as a 3-day workflow artifact; without it, nothing is kept. On Neon Free the drill's scratch copy counts against the same storage limit, so it runs on the main project only while a second copy fits, or on a second project given by `NEXUS_RESTORE_DATABASE_URL`.

## Still needs the hosted deployment

- Switch on the provider's daily backups and point-in-time recovery, and restore one into a separate project (step 5 of the pilot runbook in `DEPLOYMENT.md`). Neon Free keeps only a short restore history.
- Add the backup workflow's secrets, see its first run pass, and set up the encrypted off-site copy kept up to 35 days (the workflow artifact lasts 3 days).
- Run the drill against the hosted database with an approved `NEXUS_RESTORE_TARGET`, and record it.
- Agree recovery objectives with the founder. Proposed: at most 24 hours of lost data and service back within 4 hours.
