# Free hosting: Neon Free and Vercel Hobby

This is the step-by-step setup for running NEXUS at no cost: the database on **Neon Free** and the web app on **Vercel Hobby**, with GitHub Actions (free for this public repository) doing the background work Vercel Hobby cannot. It sits beside [Deployment](DEPLOYMENT.md), which covers the paid pilot shape.

**Status.** The code and workflows for this setup are written and tested on this machine against a fictional database (`tests/free-hosting.test.ts`). **Nothing is hosted yet.** No Neon project, Vercel project or repository secret has been created, and no hosted connection has been made. The limits below come from the providers' public plan pages; check them again before you rely on them, because plans change.

**Demo data only.** Until SIT gives written permission naming the data and who is responsible for it, this deployment holds the fictional seed and nothing else. Never import a real student, teacher or bus record into it.

## What runs where

| Part | Where | Notes |
| --- | --- | --- |
| Web app (pages, sign-in, server actions) | Vercel Hobby | Connects to Neon through the **pooled** host as `nexus_app`. |
| Database | Neon Free | PostgreSQL 17. Scales to zero after 5 minutes without queries. |
| Background worker (notices, reminders, digests, retention clean-up) | `/api/cron/worker` on Vercel, called every 15 minutes by `.github/workflows/worker-cron.yml` and once a day by Vercel Cron | One bounded pass per call, as `nexus_worker`. |
| Migrations, backups, restore drills | Your machine or GitHub Actions | Use the **direct** host as the owner role. |
| Daily backup and restore drill | `.github/workflows/backup-daily.yml` | Off until its secrets exist. |

## Limits to know

| Limit | What it means for NEXUS |
| --- | --- |
| **Cold start.** Neon suspends the database after 5 minutes without queries. The next connection waits for it to start, usually under a second, sometimes a few seconds. | The first page after a quiet spell is slower. New connections are retried up to 3 times with backoff (`lib/db-connect.ts`), so a slow start is not an error page. A plain read whose connection dropped is tried again (`readQuery`); a write is never re-run. |
| **Storage.** Neon Free allows about 0.5 GB per project. A migrated database with the fictional seed was about 31 MB on this machine. | `npx tsx scripts/storage-budget.ts` shows the size, the biggest tables and a warning at 80%. The daily backup workflow runs it too. Neon also counts its restore history, so its dashboard can show more than the script. |
| **Compute hours.** Neon Free gives a monthly allowance of compute time. | Every worker call wakes the database, which then stays on for 5 minutes. Calls every 15 minutes keep it on at least a third of the time: about 240 hours a month at the smallest size (about 60 compute-unit hours), before any real use. Compare this with the allowance on Neon's pricing page. If it is too close, change the schedule to every 30 minutes (`*/30 * * * *`), which halves it. |
| **Cron frequency.** Vercel Hobby runs a cron job at most once a day, at some time within the chosen hour. | That is why GitHub Actions calls the worker every 15 minutes. GitHub may start a scheduled run late when it is busy, and it switches off schedules in a public repository after 60 days with no repository activity. Notices and reminders can arrive up to about 15 minutes late (longer if GitHub is late). The 5-minute bus alert never waits for the worker. |
| **Alerts between worker calls.** | A request that queued an alert also sends it, right after its own answer (`lib/quick-alerts.ts`), with `WORKER_DATABASE_URL`. The 15-minute caller is optional for timely alerts. |
| **Function time.** Vercel stops a function at its time limit. | The worker route declares 60 seconds and keeps its work to a 40-second budget (`NEXUS_CRON_BUDGET_MS`, at most 50 s). Work still running at the end is left for the next pass: it is claimed with leases that expire. |
| **Function calls.** The 15-minute schedule is about 3,000 calls a month. | Small next to Hobby's monthly function allowance; each call mostly waits on the database. Check the Usage page after the first week. |
| **Plan terms.** Vercel Hobby is for personal, non-commercial use. | Fine for a fictional demo. Check the terms with the founder before a college pilot; that may need a paid plan. |
| **Backups.** Neon Free keeps only a short restore history. It is not a daily backup kept for days. | The NEXUS dump in `backup-daily.yml` is the daily backup. See "Backups" below for where the dump goes. |

## 1. Create the Neon project

1. Sign in at neon.tech and create a project named `nexus-demo`. Choose PostgreSQL 17 and the Asia Pacific region closest to Mysuru that the list offers. Neon creates the database `neondb` and its owner role `neondb_owner`.
2. Open **Connect**. Copy two connection strings for `neondb_owner`:
   - the **direct** one (connection pooling off). Its host looks like `ep-<name>-<id>.<region>.aws.neon.tech`;
   - you will build the **pooled** ones in step 4. A pooled host has `-pooler` after the endpoint ID: `ep-<name>-<id>-pooler.<region>.aws.neon.tech`.
3. Neon's strings end with `?sslmode=require&channel_binding=require`. NEXUS refuses that. **Replace the whole query with `?sslmode=verify-full`**: NEXUS checks the server's certificate, and accepts no other connection settings in the URL (`lib/database-target.ts`). Neon's certificate is signed by a public authority, so no extra certificate file is needed.

## 2. Create the restricted roles with SQL

Create `nexus_app` and `nexus_worker` **with SQL, not on the Roles page**. Neon makes every role created on its Roles page a member of `neon_superuser`, which can create databases and roles. The app and the worker must not have that.

Generate two passwords on your machine (`openssl rand -hex 24` twice) and keep them in your password manager. Then open Neon's **SQL Editor** on `neondb`, signed in as `neondb_owner`, and run:

```sql
CREATE ROLE nexus_app LOGIN PASSWORD '<first generated password>';
CREATE ROLE nexus_worker LOGIN PASSWORD '<second generated password>';
-- The 5-second statement limit lives on the role, because the pooled connection does not pass it on (step 4).
ALTER ROLE nexus_app SET statement_timeout = '5s';
ALTER ROLE nexus_worker SET statement_timeout = '5s';
```

Check that neither role has extra powers. Every column must be `false`:

```sql
SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls,
       pg_has_role(rolname, 'neon_superuser', 'member') AS neon_superuser
FROM pg_roles WHERE rolname IN ('nexus_app', 'nexus_worker');
```

The migrations give each role exactly the table rights it needs.

## 3. Run the migrations and the fictional seed (from your machine)

Use Node 24 and a checkout of the revision you will deploy. Put the values in your shell for this session only, never in a file in the repository. Use the **direct** host for the owner and the **pooled** host for the app:

```sh
export MIGRATION_DATABASE_URL='postgresql://neondb_owner:<owner password>@ep-<name>-<id>.<region>.aws.neon.tech/neondb?sslmode=verify-full'
export NEXUS_MIGRATION_TARGET='postgresql://neondb_owner@ep-<name>-<id>.<region>.aws.neon.tech/neondb'
npm ci
npm run db:migrate
npm run db:migrate   # the second run must print nothing: every migration is applied once
```

NEXUS refuses a Neon pooled host for migrations, backups and restore drills: they hold a session lock or one snapshot for the whole run, which a transaction pooler cannot keep.

Then the fictional seed, which also refuses any database that holds a non-fictional college:

```sh
export DATABASE_URL='postgresql://nexus_app:<app password>@ep-<name>-<id>-pooler.<region>.aws.neon.tech/neondb?sslmode=verify-full'
export NEXUS_RUNTIME_TARGET='postgresql://nexus_app@ep-<name>-<id>-pooler.<region>.aws.neon.tech/neondb'
export NEXUS_DB_STATEMENT_TIMEOUT=role
export NEXUS_DEMO_SEED=1
export NEXUS_DEMO_DATABASE_HOST='ep-<name>-<id>.<region>.aws.neon.tech'   # exactly the migration host
export NEXUS_DEMO_PASSWORD="$(openssl rand -hex 16)"                      # 32 characters; save it in your password manager
export BETTER_AUTH_URL='https://<your-app>.vercel.app'
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"                       # any value here; the app gets its own in step 4
npm run db:seed
```

All fictional sign-ins then use `NEXUS_DEMO_PASSWORD`. Do **not** run `npm run db:seed-demo` here: it is for a local demo database and refuses a remote one.

## 4. Create the Vercel project

1. Sign in at vercel.com with a Hobby account. Choose **Add New → Project** and import this GitHub repository. Framework: Next.js. Vercel deploys once straight away; that first deployment fails or cannot reach a database because nothing is set yet, which is expected. Under **Settings → General** set Node.js to 24.x.
2. Under **Settings → Git**, turn off automatic deployments for the production branch, or set the production branch to one that only you update. Deploy only after the migrations for that revision have run (step 3, or the release workflow in `DEPLOYMENT.md`).
3. Under **Settings → Functions**, set the function region to the one nearest your Neon region.
4. Under **Settings → Environment Variables**, add these for **Production** (and only Production):

| Name | Value |
| --- | --- |
| `DATABASE_URL` | `postgresql://nexus_app:<app password>@ep-<name>-<id>-pooler.<region>.aws.neon.tech/neondb?sslmode=verify-full` (pooled) |
| `NEXUS_RUNTIME_TARGET` | the same without the password and the `?…`: `postgresql://nexus_app@ep-<name>-<id>-pooler.<region>.aws.neon.tech/neondb` |
| `WORKER_DATABASE_URL` | `postgresql://nexus_worker:<worker password>@ep-<name>-<id>-pooler.<region>.aws.neon.tech/neondb?sslmode=verify-full` (pooled is fine: the hosted pass does not use LISTEN) |
| `NEXUS_WORKER_TARGET` | `postgresql://nexus_worker@ep-<name>-<id>-pooler.<region>.aws.neon.tech/neondb` |
| `NEXUS_DB_STATEMENT_TIMEOUT` | `role` (the 5-second limit comes from step 2; a pooler can refuse it as a connection setting) |
| `CRON_SECRET` | `openssl rand -hex 32` (64 characters). Turns on `/api/cron/worker`. |
| `BETTER_AUTH_URL` | `https://<your-app>.vercel.app`, the exact HTTPS address |
| `BETTER_AUTH_SECRET` | `openssl rand -hex 32` |
| `NEXUS_FICTIONAL_PILOT` | `true` (demo only: email and text messages go to the test mailbox inside the database, never out) |
| `AURA_MODEL_ENABLED` | `false` |
| `NEXUS_PUSH_PUBLIC_KEY`, `NEXUS_PUSH_PRIVATE_KEY`, `NEXUS_PUSH_SUBJECT` | Optional. Generate one pair with `npx tsx scripts/push-keys.ts`. The subject is a `mailto:` or `https:` contact you own. Leave empty and the server makes and keeps its own pair (`push_key` table); the subject then falls back to the sending address or the https app address. |
| `NEXUS_MAIL_PROVIDER`, `RESEND_API_KEY`, `NEXUS_MAIL_FROM` | **Leave empty** for the demo. Only with the founder's approved Resend account and a verified sending domain: `resend`, the key, and the verified address. |
| `NEXUS_MAIL_PROVIDER=gmail`, `NEXUS_GMAIL_USER`, `NEXUS_GMAIL_APP_PASSWORD`, `NEXUS_MAIL_FROM` | Free sign-in email without a domain, for a real (non-fictional) deployment: the Gmail address, a Google app password for it (16 letters, made by the account owner at myaccount.google.com/apppasswords with 2-step verification on), and optionally a display name such as `NEXUS College OS`. Gmail allows about 500 recipients a day; NEXUS caps itself at 400 a day and 12,000 a month (`NEXUS_MAIL_DAILY_CAP`, `NEXUS_MAIL_MONTHLY_CAP`). Mark the password as Sensitive in Vercel. |
| Gemini | No Gemini adapter exists in this build. If one is added, its key will be listed here (placeholder `GEMINI_API_KEY`). Leave it unset. |

Leave out `MIGRATION_DATABASE_URL`: the owner login never goes to Vercel. Vercel sets `VERCEL=1`, which makes NEXUS use a small connection pool (3 connections, idle ones closed after 5 seconds, 5-second connect limit, 3 connect retries). `NEXUS_DB_POOL_MAX`, `NEXUS_DB_IDLE_MS`, `NEXUS_DB_CONNECT_TIMEOUT_MS` and `NEXUS_DB_CONNECT_RETRIES` change these if ever needed.

5. Deploy. Open `https://<your-app>.vercel.app/api/health`: it must say `"status":"ok"`. Then sign in at `/login` with a fictional account from the [demo guide](DEMO_GUIDE.md) and the `NEXUS_DEMO_PASSWORD` from step 3.

`vercel.json` registers the daily Vercel cron (`/api/cron/worker` at 21:30 UTC, which is 03:00 in India). Vercel sends `CRON_SECRET` as a bearer token by itself.

## 5. Turn on the 15-minute worker

In GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:

- `NEXUS_WORKER_URL`: `https://<your-app>.vercel.app/api/cron/worker`
- `CRON_SECRET`: the same value as in Vercel.

The **Hosted worker pass** workflow then calls the route every 15 minutes. Until both secrets exist it prints "not configured" and does nothing. To check it at once, open **Actions → Hosted worker pass → Run workflow**: the log shows `HTTP 200` and each step's state.

The route answers:

- **404** while `CRON_SECRET` is unset or shorter than 32 characters (the route is off);
- **401** without `Authorization: Bearer <CRON_SECRET>` or with any other value (checked in constant time);
- **503** if the worker database cannot be reached;
- **200** with the pass: `done`, or `partial` when a step failed, was still running at the end of the budget, or had no time left. Counts and step states only.

## 6. Turn on the daily backup

Add these repository secrets:

- `NEXUS_BACKUP_DATABASE_URL`: the **direct** owner URL from step 3 (`…?sslmode=verify-full`).
- `NEXUS_BACKUP_TARGET`: the same without the password and the query.
- `NEXUS_BACKUP_ENCRYPTION_KEY` (optional): `openssl rand -hex 32`, also kept in your password manager. Without it, no copy is kept.
- `NEXUS_RESTORE_DATABASE_URL` and `NEXUS_RESTORE_TARGET` (optional): the direct owner URL and target of a **second** free Neon project, used only for restore drills.

Optional repository variables: `NEXUS_PG_MAJOR` (default `17`, must match the Neon server) and `NEXUS_DB_STORAGE_LIMIT_MB` (default `512`).

Every day at 20:15 UTC (01:45 in India) **Daily backup and restore drill**:

1. checks storage and warns at 80% of the limit;
2. runs `scripts/backup.ts` (custom-format dump plus manifest, see [Backup and restore](BACKUP_AND_RESTORE.md));
3. runs `scripts/restore-drill.ts`: it restores the dump into a new scratch database, checks the migration ledger, the row counts and college integrity, and drops it. The scratch copy briefly doubles the storage used, so on the main project it runs only while a second copy fits (`copyFits` in the storage check). Otherwise it needs the second project above, and the run shows a warning;
4. keeps the dump only if `NEXUS_BACKUP_ENCRYPTION_KEY` is set: the dump and its manifest are encrypted with it (GnuPG, AES-256) and kept as the `nexus-backup-encrypted` artifact for **3 days**. Then GitHub deletes it.

**Where the dump goes.** This repository is **public**. Its Actions logs are public, and anyone signed in to GitHub can download a public repository's artifacts, so they are **not** private to collaborators here. (In a private repository they would be limited to people with read access.) That is why the workflow prints only sizes and pass or fail, never uploads an unencrypted dump, and deletes its local copies at the end. Without the encryption key the dump lives only on the throwaway GitHub runner and is gone when the job ends: the run then proves that a backup can be made and restored, but keeps nothing.

To keep a copy longer than 3 days, download the encrypted artifact within those days into the team's encrypted store, and delete it there after 35 days at most ([Backup and restore](BACKUP_AND_RESTORE.md)). To restore it: `gpg --decrypt <file>.dump.gpg > <file>.dump` (and the same for the manifest), then follow the restore drill in that document.

## 7. Know when something fails

`https://<your-app>.vercel.app/api/health` says one of three things, without a sign-in and without anything about a person:

| Answer | Meaning |
| --- | --- |
| `"status":"ok"` | The app and its database answer. |
| `"status":"degraded"` | They answer, but in the last 15 minutes a part of a page could not be read on this release. `failed` lists the part, a short code and how often: `{"part":"home.bus","code":"timeout","failures":3}`. The person saw that part say so; the rest of their page worked. A part that starts with `page/` is a page that failed as a whole. |
| `"status":"unavailable"` with HTTP 503 | The database cannot be reached. |

With `?strict=1` the answer is HTTP 503 for "degraded" too, so a monitor that only looks at the status notices both.

Codes: `timeout` (a query ran into its 5 second limit), `database-busy` (no free connection), `database-down`, `db-` and PostgreSQL's own code (`db-42P01`: a table is missing, so a migration has not run), `error` (anything else; the server's log has the line).

**A free watch without a new account.** In GitHub, open **Settings → Secrets and variables → Actions → Variables** and add `NEXUS_HEALTH_URL`: `https://<your-app>.vercel.app/api/health`. The **Is the app well** workflow then asks every 30 minutes and fails when the app is down or degraded, and GitHub emails the person who last changed the schedule in that file. Check that address and that "Actions" is on under your GitHub **Settings → Notifications**. GitHub can start a scheduled run late, and in a public repository it stops schedules after 60 days without a commit, so this is a safety net, not an alarm to the minute.

**A quicker outside watch (your step, it needs an account).** Any free uptime service that can check a web address every few minutes works. Give it `https://<your-app>.vercel.app/api/health?strict=1`, tell it that only HTTP 200 is good, and put your own email or phone in as the contact. Nothing has to be installed and no key is needed. Neon Free counts the time the database is awake, and a check every five minutes keeps it awake all day; every 30 minutes on the hour and half hour, together with the worker, costs next to nothing.

## Checking it later

- **Storage:** run `npx tsx scripts/storage-budget.ts` with the step 3 migration variables, or read the backup workflow's storage line. Add `--strict` to make it fail at 80%.
- **Worker:** the Automation Centre shows schedules with their last run and outcome. A heartbeat named `hosted-cron` is the route's.
- **JIT:** if `SHOW jit;` says `on` on your database, run `ALTER ROLE nexus_app SET jit = off;` once. The pages' queries are short; compiling them would take longer than running them.
- **Cold starts:** the first request after a quiet spell is slower; repeated failures in Vercel's logs ("could not start") mean the database or its credentials are wrong, not a cold start.

## When SIT permits real data

This free setup is for the fictional demo. Before any real person signs in, follow the pilot runbook in [Deployment](DEPLOYMENT.md): written permission from the college, the founder's approval of hosting and email spend, a fresh database without the fictional seed, a provider backup with a recorded restore, and plan terms that allow the use.
