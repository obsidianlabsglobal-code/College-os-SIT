# Privacy and retention

What NEXUS keeps, for how long, and who deletes it (ID-010). Pilots use fictional data only, until the college gives its permission in writing.

## Short-lived data the worker deletes

The background worker (`npm run worker`, role `nexus_worker`) deletes these about once an hour. Each run is recorded in `retention_run`, and the office sees the last run on Pilot health. The code is in `lib/retention.ts`.

| Record | Kept for (default) | A college may set | Why it exists |
| --- | --- | --- | --- |
| Development mailbox | 1 day | No (tied to an email, not a college) | Sign-in codes on local and fictional pilots, before an email provider is approved |
| Sign-in code request times | 7 days | No (tied to an email) | Limits how many codes one email can request |
| Phone alert messages | 7 days | 1 to 30 days | Woken phones fetch them once; the in-app view reads the same queue |
| Failed sign-in records | 30 days | No (tied to an email) | Pilot health shows who cannot sign in |
| Recent searches | 90 days | 7 to 180 days | Offered back to the same person in the search bar |

### Per-college periods

The office of a college can set its own keep period, with a reason, on Pilot health for the records above that belong to one college (phone alert messages and recent searches). The period must stay between the floor and the ceiling in the table; the database enforces the same bounds (`db/216_retention_settings.sql`). Each change is audited under the admin's name (action `retention.period_set`; record class and days only). The worker uses the college's period, or the default when none is set. Records tied to an email rather than a college keep one period everywhere, because one email can belong to several colleges.

## Records that are kept

These records are kept, so decisions and marks stay traceable:
- academic records: attendance revisions, submissions, grades, results;
- the audit log, which holds metadata only;
- consent acceptances;
- cases and their decisions;
- transport boarding and incident records.

Ending a membership or roster hides these records from the person and from their former classmates. Deletion requests for a real college follow its policy and must be approved by a human. No deletion tool exists yet.

## Backups

`docs/BACKUP_AND_RESTORE.md` covers what is backed up (the database, private files included), how long backups are kept per record class (never more than 35 days, so deleted or expired data is gone from every backup 35 days after it leaves the live database), who may restore, encryption, and the restore drill. The backup and drill are scripted and tested locally on fictional data. Scheduling, the off-site copy and the provider's own backups wait for the hosted deployment.

## Not covered yet

- **Calendar addresses:** only a SHA-256 fingerprint of the address is kept (`calendar_feed`), with when it was made and last read. The file holds the person's own subjects,
  rooms, times and holidays, no names. It stops when they stop it, make a new one, are suspended or leave.
- **Transport positions:** Dot's transport work owns their retention.
- **Per-college periods for email-keyed records:** the development mailbox, sign-in code requests and failed sign-ins are not tied to one college, so they keep one period for everyone.
