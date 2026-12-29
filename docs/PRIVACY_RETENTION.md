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
| Wrong password counts | 2 days | No (tied to an email) | The wait at sign-in after several wrong passwords on one email |
| Who opened a student's records | 1 year | No | The student sees it on Your data, the office in the audit log (Records opened). One line per opening: who, what kind of record, whose, when. A refresh within ten minutes is the same opening. The app can only add lines (`record_access`, `lib/record-access.ts`) |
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

Ending a membership or roster hides these records from the person and from their former classmates. Deletion requests for a real college follow its policy and must be approved by a human. The deletion tool described under "Ask for deletion" below is started by people only; there is no timer.

## What each person can do about their data

Settings has a **Your data** page for everyone who signs in (`app/settings/data`, `lib/your-data.ts`, `lib/data-copy.ts`):

| Duty | What the app does | What stays with the college |
| --- | --- | --- |
| Say what is kept and why | Plain lines on the page, and the privacy notice in full | Read the wording and correct it. **Needs the college's review** |
| Give a copy | One file (a page, or JSON) with the person's own records at that college that they can open themselves. No other person's name, no unpublished mark. Each copy is recorded | Answer questions about what the file leaves out |
| Correct it | Students use the existing name and USN requests; staff find the office | Check and decide |
| Take a choice back | Every optional choice that is on is listed with one button: phone alerts, being found by classmates, profile and sports visibility, research and mentor listings, trials, parent access, skill passport links, phone help for bus trips | Nothing |
| Ask for deletion | A request with a date, a state and the college's written answer (`deletion_request`). The office answers on College setup, Privacy and staff sign-in. Nobody answers their own. An agreed request to delete everything a student has is carried out there by a tool: it lists what goes and what stays, a first person checks it and types the name, a second person (the office or the principal) types it again and deletes, in one step or not at all. The rule for each table is in `erasure_rule` (migration 185); a new table without one fails `tests/erasure.test.ts`. Marks, attendance, results, payments and the audit trail stay without a name. Staff accounts, and requests for one part only, are not done by the tool | Decide, check which records must be kept by law, do requests for one part by hand, and note it in the register that `docs/BACKUP_AND_RESTORE.md` asks for |
| Name a contact | The office sets a person or office and how to reach them. Until then the page says that there is no contact yet | Name the contact before real records are used. **Needs the college's review** |

The app does not claim that a college meets India's Digital Personal Data Protection Act or its rules. The words on the page, the notice, the answer times and which records must be kept **need review by the college and its adviser** before real records are used.

## If personal data may have been exposed

Steps for the operator and the college. The legal duties, time limits and message wording in steps 5 and 6 **need the college's review**; check the rules in force on the day.

1. **Write down the time and what was seen.** Who noticed, when, and which screen, file, account or address. Keep a private note outside this public repository, and do not copy the exposed data into it.
2. **Stop it.** Whichever fits: the account's owner uses "End sessions on all devices" and changes the password; the office ends a membership; the operator rotates the exposed secret (database login, sign-in secret, provider key) or puts the previous release back. Rotating the sign-in secret signs everyone out.
3. **Keep the evidence.** Do not delete logs or records. Take a backup (`docs/BACKUP_AND_RESTORE.md`), because failed sign-ins and code requests are cleaned up after days.
4. **Find out who is affected.** The audit log shows which records an account opened or changed and when (Audit log). Failed sign-ins are on Pilot health. List the people, the kinds of record and the period, and say what is not known.
5. **Tell the college's named contact at once,** with what is known and unknown. The college decides on, and sends, the notice to the Data Protection Board and to each affected person, without delay. A follow-up report with more detail is usually expected within 72 hours.
6. **Tell each affected person in plain words:** what happened, which of their data, what it could lead to, what has been done, what they can do now, and who to ask.
7. **Fix the cause, with a test that would have caught it,** and record the date, the cause and the fix. Describe the fix in the public repository only once it is live, and without details that would help someone repeat it.

## Backups

`docs/BACKUP_AND_RESTORE.md` covers what is backed up (the database, private files included), how long backups are kept per record class (never more than 35 days, so deleted or expired data is gone from every backup 35 days after it leaves the live database), who may restore, encryption, and the restore drill. The backup and drill are scripted and tested locally on fictional data. Scheduling, the off-site copy and the provider's own backups wait for the hosted deployment.

## Not covered yet

- **Calendar addresses:** only a SHA-256 fingerprint of the address is kept (`calendar_feed`), with when it was made and last read. The file holds the person's own subjects,
  rooms, times and holidays, no names. It stops when they stop it, make a new one, are suspended or leave.
- **Keys for other software:** only a SHA-256 fingerprint of a key is kept (`outside_key`), with its name, who made it and took it back, and when it was last used. A key reads the class timetable, notices to the whole college
  and counts per class; a class with fewer than five students gives no counts. No name, mark, USN or one student's attendance leaves this way. Making, taking back, the first use of each day and every draft are in the audit log. Rules: `/help/software`, `lib/outside-key.ts`.
- **Transport positions:** Dot's transport work owns their retention.
- **Per-college periods for email-keyed records:** the development mailbox, sign-in code requests and failed sign-ins are not tied to one college, so they keep one period for everyone.
