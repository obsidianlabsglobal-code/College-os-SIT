# Scheduled work: what really runs on the live host

Checked in code at `dc2fd23e` on 24 Dec 2026, then changed on `ascension/library`. The live database and its logs were not read.

**Changed on 28 December 2026 (`next/alerts`): alerts no longer wait for the night.** Read "Alerts right after a change" first. The tables below still
describe the nightly pass, which stays as it was and does everything else.

## Alerts right after a change

A web request that queues work also starts one small worker pass, after its own answer has been sent (`lib/quick-alerts.ts`, Next.js `after`). It
uses the worker login the host already has. There is no new service, secret, setting or timer.

- **How a request is known to have queued work.** Every queued job is one insert into `job`, whichever action, page or database function wrote the event.
  A trigger there answers the statement with one INFO message on the same connection (SQLSTATE `NXJOB`). `lib/db.ts` hears it and passes it on
  inside the request that is using the connection. No action announces anything, and no query is spent on asking.
- **What one pass does.** Up to 5 seconds of new work: jobs (in-app alerts), then phones, then staff email. What does not fit waits for the next
  pass or the night. The nightly recurring schedules, feeds and digest are not part of it.
- **One at a time.** Requests of one server share a pass in memory; servers share one claim in `quick_alert_pass`, taken over the web app's own
  connection. Only the holder opens a worker connection. A request that comes while a pass is running is counted, and the holder looks once more
  before it lets go. If the holder dies, the claim ends after 20 seconds, a job's claim after 60.
- **Recent work only** (`lib/quick-alerts-sql.ts`). A pass takes work that became due after quick alerts were last switched on (for the very first pass:
  at most 10 minutes before it) and within the last 24 hours. An old backlog is left to the nightly pass, so the count before going live still applies.
- **Work whose time comes later** (a phone alert held at night, a second try, "due within 24 hours", 48 hours without review) queues nothing new when
  it falls due. The first request a server answers, and then one request in five minutes per server, also looks once, after its answer, whether any is
  due; all servers together look once in four minutes (`quick_alert_pass.looked_at`, one short statement on a table of one row). A look also runs the
  reminder schedules that are due: library, fees, attendance below the minimum and the mentors' digest. They cover all colleges at once, so they wait for the night while any
  college has switched to "only at night". This is also the fallback if the INFO message were ever lost between the database and the app: alerts then take
  up to five minutes of use instead of a second. Nothing runs when nobody uses the app, and an idle database is not kept awake.
- **When nobody opens a page.** From the first deploy that has `schedules` in `vercel.json`, the host calls `/api/cron/alerts` once an hour from 7 AM to 8 PM (India) and starts the
  same look (`handleCronLook`). It shares the look's one turn in four minutes and the pass's claim, so two calls, or a call beside a page view, send nothing twice. Same secret as the
  night run; the night run is unchanged and still does everything else. To stop it without a deploy: Vercel, Observability, Schedules, `day-alerts`, Disable. Limits: `docs/DEPLOY_FREE.md`.
- **Night.** From 21:00 to 07:00 notices and reminders appear in the app only. The first request that looks after 07:00 wakes the phones, unless
  the alert is over 18 hours old or its notice has ended.
- **Not touched:** safety reports, transport reports, SOS and other safety or transport-office phone alerts, and safety texts. They keep their pace until
  the college approves who answers them.
- **Off switch.** The office: Automation, "Send alerts only at night" (`channel_setting.quick_alerts`). The whole server, one statement as the
  database owner: `UPDATE quick_alert_pass SET enabled=false`; on again: `SET enabled=true, since=NULL`. Either way nothing that waited is sent in one go.
- **How to see it working.** `SELECT since,last_run_at,asked FROM quick_alert_pass`, the Automation page, and one log line per pass with counts only.

Measured on the build machine with the database next to it: the answer was out after 11 ms, inbox and phone told 80 ms after the action began. In a real
Next.js development server the alert was there 0.2 seconds after the notice was published. On the live host expect one to a few seconds. Not measured there.

## How the host runs work

- Vercel Hobby calls `/api/cron/worker` once a day, at some minute of the hour from 21:30 UTC (03:00 to 03:59 in India): `vercel.json`.
- One pass has 40 s (`lib/cron-worker.ts`). The 15-minute caller (`.github/workflows/worker-cron.yml`) needs two repository secrets and the
  default branch, and has never run in production. Nothing else on the host runs scheduled work; `scripts/worker.ts` needs an always-on server.
- So "every hour" means once a night, and anything the app hands to the worker during the day waits for 03:00 the next morning.

"Runs" below means today, with the one nightly pass. Yes: in time for its promise. Late: it happens, but hours or a day after people expect it.
Never: it did not happen before this change, or still does not.

## Recurring schedules (`worker_schedule`, `lib/schedules.ts`)

| Job | Trigger | Runs on hosting | Evidence | Fix |
| --- | --- | --- | --- | --- |
| `retention` | hourly, so nightly | Yes | Keep periods are days | None |
| `scheduled-ends`: end access | nightly, India date | Yes for up to 100 people a day, **late** beyond that | `runScheduledEnds` stops at 100 (`lib/lifecycle.ts`), so a batch of 300 leavers kept access up to 2 extra days | Batches repeat while time lasts |
| `scheduled-ends`: lift suspensions | nightly | Yes | One statement, no limit | None |
| `attendance-shortage`: alert to students | nightly | Yes, next morning. **Could fail every night** in a big college | One statement under the 5 s limit. 2,000 students and 480,000 marks took 4.3 to 6.7 s on this machine | Scans may take up to 20 s of the pass |
| `attendance-shortage`: mentors' digest | after 17:00 college time | **Never** | `attendance_shortage_scan` leaves early before 17:00; the pass is at 03:00 (`db/930`) | `attendance_digest_catch_up` sends the day before's digest on the next pass, once a day |
| `fee-due-reminders` | 3 days before, on the day | Yes in the app. If the pass on the due date fails, that one is lost | `db/971` | None |
| `library-reminders` (new) | due soon, today, overdue; hold ready | Yes in the app | `db/999_…_020`, `tests/nightly-pass.test.ts` | New. After missed nights only the current stage is sent |
| `course-feedback` (31 Dec 2026) | a round opened, closes tomorrow, or is over | Yes in the app | `db/999_…_231`, `tests/course-feedback.test.ts` | New. Nothing to do until a head of department opens a round. Counting also happens when a teacher, a head or the principal opens the page |
| `transport-upkeep` (new): bus positions over 7 days | promised at 168 hours | **Never** automatically; only the office's own purge button | Only `scripts/transport-maintenance.ts` did it and nothing calls that | Deleted nightly, without that script's phone messages |
| `transport-upkeep` (new): driver documents 30 and 7 days ahead | exact day | **Never** | `transport_driver_enqueue_reminders` was called only by the same script | Nightly; the driver sees it in the driver app |
| `transport-trips` (new, 28 Dec): the next 7 days' bus trips | nightly, India date | **Never** before: the office pressed a button every week | `db/999_…_070_trips_by_themselves.sql`, `tests/transport-week-trips.test.ts` | The button and the job call one database function. Holidays in the college calendar are left out. Off while `NEXUS_TRANSPORT_LIVE_ENABLED` is off, and for a college that turned it off on the Transport page. One night adds 7 days, so up to six missed nights leave no bus without a trip; the page says how far trips reach |

Every interval must stay well under a day. A "24 hours" schedule would skip a day whenever the host starts a few minutes earlier than the day before
(a test simulates 12 nights, each 9 minutes earlier).

## Jobs started by an event (`automation_rule`, `lib/automation.ts`)

Before: one batch of 10 a night for the whole server. Each class with attendance recorded makes one job and each published assignment two, so
more than 10 events a day grew without bound. Now batches repeat for up to 60% of the time left. With 10 ms added to every database round trip, one
pass finished 250 jobs in 23 s, and later steps still ran. Above roughly 250 events a day on such a link the queue would still grow.

"Late" in this table means: when only the nightly pass runs. With quick alerts on, all of them except `safety-escalate` go out within seconds of the event, or,
for a time that falls due later, with the first request that looks after it.

| Job | Trigger | Runs on hosting | What people notice |
| --- | --- | --- | --- |
| `class-cancel-notify`, `class-change-notify`, `class-room-notify` | class cancelled, moved, new room | **Late: usually after the class** | The timetable is right at once, but the alert comes at 03:00. Alerts for classes over by more than 24 hours are now dropped |
| `notice-published-notify` | notice published | Late, next morning | The notice is on the Notices page at once; the alert is not |
| `assignment-published-notify`, `grade-published-notify` | published | Late, next morning | The record shows at once |
| `assignment-deadline-reminder` | 24 hours before | Late: 0 to 24 hours before. **Never** for some deadlines from 03:00 to 04:00, or assignments set and due between two passes | |
| `request-*`, `attendance-correction-*`, `case-assigned-notify`, `case-closed-notify`, `sport-*`, `meeting-moved-notify` | a person acts | Late, next morning | A meeting moved to the same day is not alerted in time |
| `attendance-summary-prepare` | attendance recorded | Late, next morning | |
| `safety-escalate` | no owner after the approved window (24 hours by default) | **Late: 24 to 48 hours after the report** | Nothing alerts the office when the report is filed; it is on the Cases page |
| `request-sla-escalate` | 48 hours without review | Late: 48 to 72 hours | |
| `partnership-renewal-remind` | 09:00 on the notice date | Late by a day | Harmless: days or weeks of notice |
| Weekly operations digest (`deliverDigests`) | Monday 08:00 | Late: Tuesday 03:00 | Leaders see it a day later |

## Phone, email and outside feeds

| Job | Trigger | Runs on hosting | Evidence | Fix |
| --- | --- | --- | --- | --- |
| Phone alerts for notices, fees and safety pages | queued in `push_message` | **Never** | The hosted steps left out `deliverPush`, though `scripts/worker.ts` has it; a message older than an hour is dropped | The "channels" step now sends phones first. Safety and transport-office alerts are left out of the pass on purpose: sending them hours late, or at all, needs the college's approved response policy. Notices, fees and library reminders are held from 21:00 to 07:00, so the 03:00 pass never wakes a sleeping student. With one pass a day they therefore still **do not reach phones**; the in-app alert does |
| Phone alert when a held book is ready | librarian records the return | Yes, at once | Sent by the web request after it saves | New |
| Bus delay, cancellation, approaching | driver or office acts | Yes, at once | `wakeBusPhones` | None |
| **Rider SOS, driver SOS, "Rider needs assistance", driver report to the office** | rider or driver acts | **Never on phones** | Queued at `lib/transport/sos.ts:56`, `driver-workspace.ts:265`, `incident-responses.ts:31`, `disruptions.ts:176` with no `wakeBusPhones`. The Transport page shows them | **Open, transport lane:** pass the new ids to `wakeBusPhones` |
| Staff email and safety texts | queued in `channel_delivery` | Late, next morning; was 10 a night | `deliverChannels({ limit: 10 })` | Batches repeat, still inside the email allowance |
| A failed phone, email or text try | retry in 30 s to 4 min | Late by a day; a phone retry over an hour old is dropped | Backoff in `lib/push.ts`, `lib/channel-delivery.ts` | None |
| Research feeds | every 6 hours | Off (no setting). If on: once a night, 3 feeds | `lib/research-feeds.ts` | Batches repeat |
| "Promised bus update overdue" | promised time passes | Only while a Transport page is open | `app/api/transport/office-alerts` checks it; the nightly script does not run | None |

## Class changes and work due soon on phones

- A cancelled class, a new time and a new room (`class`) and work due within a day that was not handed in (`reminder`) are written by the same jobs as the alerts in
  the app, for students who switched phone alerts on, and leave with the pass after the request. Each kind has its own switch on the Notifications page.
- Quiet from 21:00 to 07:00 college time. A change to a class that starts before 10:00 the next morning may ring until 22:00 and from 06:00.
- Looked at again when sent: a class that has started, was changed once more or is no longer the student's, and work that was handed in, is dropped.
- A cancellation or a new room rings only within 7 days of the class, so a subject taken off the timetable for the term rings once and not for every week.
- An alert that waits (for the morning, or for a second try) leaves with the next request that looks. On a server nobody opens, it waits for the nightly pass.
- `tests/phone-class-alerts.test.ts` sends 100 changes to 60 students through the real queue and prints how long each alert took.

## Things that look scheduled but need no job

- A holiday added after its trips were made cancels nothing by itself. The Transport page offers one press, which also tells the riders; a removed
  holiday brings those trips back on the next pass or button press.
- Study blocks have no reminder and promise none.
- Duty, guardian grant, notice, club check-in and sign-in code expiry are checked when read, so they are always exact.
- The 5 and 15 minute trip reminders run inside the driver app.
- The nightly database copy runs in its own private repository, made from `ops/private-backup` (`docs/BACKUP_AND_RESTORE.md`).

## Before the first deploy

The first pass sends everything that has been waiting since the last batch of 10. See how much that is:

```sql
SELECT rule_key,count(*),min(run_after) FROM job WHERE status='queued' AND run_after<now() GROUP BY 1 ORDER BY 2 DESC;
```

Old news is dropped instead of announced (`freshDays` in `lib/automation.ts`); RELEASE_READINESS.md lists what, and how to count the rest first.

## What made alerts timely

Nothing inside one nightly pass could. The small pass after a web request was built, because it needs nothing from the owner. The 15-minute caller stays
possible beside it (two GitHub secrets, `docs/DEPLOY_FREE.md` step 5); both take jobs with the same claims, so neither repeats the other.
