# Release readiness

Base: live commit `dc2fd23e`. Way back: promote the deployment that serves `dc2fd23e`. The new migrations only add tables, columns, triggers and
functions (011 also points the bus fee record at the student instead of their stop choice), so the older build keeps working on the new schema (each lane ran older test files against it).

## Must be true before going live

1. The whole local suite passes on fresh databases, and CI passes on the exact commit, browser tests included.
2. The independent review has no open S0 or S1 finding on changed code.
3. Migrations: clean run, second run, and upgrade from the live schema.
4. A tester who wrote none of it has walked the new screens with fictional data.

## Decisions that are the founder's or the college's

1. Timely alerts: done on `next/alerts` (28 December). Alerts go out seconds after a request, without a new secret (SCHEDULED_WORK.md, "Alerts right
   after a change"). The office can switch it off on the Automation page. After the deploy, publish one test notice and check that its reach appears.
2. SOS and safety alerts on office phones: they show on the Transport and Cases pages but no phone rings. Needs the college's approved response
   policy (who answers, when, and that it does not replace emergency services).
3. One attendance minimum and one way to compare: four minimums are stored today, and the policy page treats 84.95% to 84.99% as 85% while exam
   eligibility does not. Two screens can therefore disagree about one student. The staff counts below the minimum already use exact counts.
4. Whether a new teacher may correct attendance recorded before they took over.

## Way back

The older build (`dc2fd23e`) keeps working on the schema with 010 to 013, 020, 021 and 040; 88 of its own transport, library, lab, operations and
guardian tests pass there. Nothing needs undoing. While it runs:

- One trip per service per day still holds, because the database keeps the rule (`transport_trip_once`, 012), not the app. The older "create week
  trips" leaves such a day out. Its "create one trip" says "Choose an active schedule and a date on its service day" for a day that already has one.
- A service it retires and adds again within the hour (or at the same time) counts as the same service. Trips already planned keep the old time there;
  only the newer build moves them to the new one.
- Its sheet import changes the bus list only, not a route's stops, and does not tell a rider whose stop left the list. "My bus" says "none chosen yet".
- A hold the library desk released reads as cancelled. The reason stays stored.

# Waiting alerts: the go-live step

Added 25 December 2026. Nothing on the live app was read or changed.

**Why it matters.** The live build handles 10 jobs a night, so older ones may be waiting. The new build clears the queue in one pass. The live app has real
students, so count first and decide before that pass runs.

**What the new build drops by itself.** Results, decided requests and corrections, closed cases, sports news and notices older than 7 days;
attendance summaries older than 3; notices past their last day; meetings and classes already over; assignments past their deadline. Work still waiting
for someone (a request to review, a correction to decide, a case to handle) has no age limit, because an old one matters more.

**What does not happen.** Going live sends nothing of the backlog by itself: alerts right after a change take only what became due in the 10 minutes before
the first one, or later. The backlog goes out only in the nightly pass, between 03:00 and 03:59 India time. No student's
phone rings then: notices and reminders stay silent from 21:00 to 07:00. Those that the night pass prepared (a notice still within its days, fees, library)
reach phones after 07:00, when somebody first uses the app.

## Order of steps

1. Count on the current live build, before anything is deployed: run `go-live/waiting-alerts.sql`. It works on the old and the new database.
2. Deploy after 04:00 India time, never in the evening. That leaves most of a day before the first pass.
3. Count again after the deploy, because people kept working. Decide with the table below, and act before 02:30.
4. The next morning, count once more. The queue should be empty, apart from "put off" and "held by pause".

## How to count

- **Exact:** paste `waiting-alerts.sql` into the database's own SQL page. It is read only and returns numbers, never a name, title or id. It gives:
  the kinds waiting, how many are too late and will be dropped, how many will be sent and to at most how many people, how many land on one student,
  and what the queue does not show (library reminders, mentor summaries, staff emails).
- **Rough, inside the app:** the office's Automation page shows "scheduled or waiting" for each kind. It also counts work that will be dropped, and it leaves
  notices out.
- This needs the live database or an office sign-in. I have used neither, so somebody with access runs it, or Krishna says yes to it.

Rehearsed on made-up data, 92 waiting jobs and 40 students. The forecast matched the real pass for every kind: 400 class moves, 360 assignments, 200 cancellations,
40 deadline reminders and 5 attendance summaries. Notices were forecast at 141 and 138 were sent, because the author is not told. 28 alerts for one student was
forecast and 28 arrived.

## What to do with the number

These limits are my suggestion, not a college rule.

| Result | Do |
| --- | --- |
| No student gets more than 5, and no staff email or text is waiting | Let the pass run |
| One or two kinds make the number large | Hold or clear only those kinds, below |
| Any student gets more than 20 | Clear the large kinds. The inbox shows the newest 20, so newer alerts would push the rest out of sight |
| Staff emails or safety texts are waiting | Settle these first. They leave the app and cannot be taken back |

## What holds them back

All in the office's Automation page, one kind at a time, with no deploy.

- **Hold: "Pause rule".** The waiting work and new work of that kind stay in the queue. Rehearsed: 15 assignment jobs held, none sent. "Resume rule" lets them all go
  on the next pass, so a pause only delays them. After 7 days most kinds are too old and drop out instead of being sent.
- **Clear: "Disable rule", then "Resume rule" straight away.** The waiting work of that kind is cancelled for good, and new events alert as usual. Rehearsed: 30 class
  moves cleared, none sent, and a move made afterwards was announced. What was moved, set or marked stays on its own page; only the alert is lost.
- **Never pause or clear** "safety report without an owner". Do not clear deadline reminders, agreement renewals or requests waiting over 48 hours: that also
  cancels the ones set for a later day.

Two kinds have no button on the live build:

- **Notices.** The live build's Automation page leaves this kind out; the new one shows it, so after the deploy it can be paused like the rest (PR-027).
  Notices older than 7 days are dropped anyway.
- **Library reminders.** One per book due within 2 days or overdue. If there are too many, the reminder's next run can be moved in the live database.

Both are changes to the live database, so each needs Krishna's yes first. I would not turn off the whole nightly pass: it also ends access that has expired and
deletes old bus positions.

## Way back

An alert already sent stays in the inbox. Going back to the old build stops more of them, but takes none back. This is why the count comes first.
