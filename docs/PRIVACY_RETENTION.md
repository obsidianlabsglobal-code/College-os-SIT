# Privacy and retention

What NEXUS keeps, for how long, and who deletes it (ID-010). Pilots use fictional data only, until the college gives its permission in writing.

## Short-lived data the worker deletes

The background worker (`npm run worker`, role `nexus_worker`) deletes these about once an hour. Each run is recorded in `retention_run`, and the office sees the last run on Pilot health. The code is in `lib/retention.ts`.

| Record | Kept for | Why it exists |
| --- | --- | --- |
| Development mailbox | 1 day | Sign-in codes on local and fictional pilots, before an email provider is approved |
| Sign-in code request times | 7 days | Limits how many codes one email can request |
| Phone alert messages | 7 days | Woken phones fetch them once; the in-app view reads the same queue |
| Failed sign-in records | 30 days | Pilot health shows who cannot sign in |
| Recent searches | 90 days | Offered back to the same person in the search bar |

## Records that are kept

These records are kept, so decisions and marks stay traceable:
- academic records: attendance revisions, submissions, grades, results;
- the audit log, which holds metadata only;
- consent acceptances;
- cases and their decisions;
- transport boarding and incident records.

Ending a membership or roster hides these records from the person and from their former classmates. Deletion requests for a real college follow its policy and must be approved by a human. No deletion tool exists yet.

## Not covered yet

- **Backups:** these are the hosting provider's responsibility and are not configured. No hosted deployment exists.
- **Transport positions:** Dot's transport work owns their retention.
- **Per-college periods:** the periods above are the same for every college. They become per-college settings once a college asks for different ones.
