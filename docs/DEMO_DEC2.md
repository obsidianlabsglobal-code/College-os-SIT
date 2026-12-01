# NEXUS College OS — demo script for 2 December 2026

One fictional college day across five roles, about 20 minutes. Everything runs locally on fictional data: Northfield Institute · Fictional demo. Nothing here is hosted, connected to SIT records, or validated with real users.

## Demo set (17 capabilities; transport leads)

| # | Capability | Registry | Status | Shown in step |
| --- | --- | --- | --- | --- |
| 0 | **The bus:** transport office starts a simulated trip; the student sees their bus, distance to their stop and the estimate, clearly labelled simulated | TR-001, TR-003, TR-010 (dot/transport) | Tested locally (simulated only; no live phone tracking) | 0 |
| 1 | Student Today: next class, open work, attendance | SA-001 | Tested | 1 |
| 2 | Submit an assignment | SA-012 | Tested | 2 |
| 3 | Attendance correction request and teacher decision | SA-021 | Tested | 3, 6 |
| 4 | Attendance what-if planning | SA-008 | Tested | 3 |
| 5 | Teacher mission control and evaluation queue, publish a result | FC-001, FC-011, FC-012 | Tested | 5 |
| 6 | Course outcomes: HOD approval and attainment | DH-012 | Tested | 7 |
| 7 | Enrollment letter request handled by the office | AD-010 | Tested | 4, 9 |
| 8 | Certificate issue and public verification | AD-011, AD-012 | Tested | 10 |
| 9 | Placement drive: apply, shortlist, offer | CR-002, CR-032 | Tested | 4, 11 |
| 10 | Sports: trial, selection with inbox notice, league table | SP-004, SP-007, SP-010, SP-011 | Tested | 4, 8 |
| 11 | Lab booking with supervising teacher and office approval | OP-002 | Tested | 4, 12 |
| 12 | Principal institution dashboard and quality indicators | LE-001, LE-004 | Tested | 13 |
| 13 | Decision simulation (attendance minimum) | LE-018 | **Partial**: only the attendance-minimum scenario is modelled; that is the part shown | 13 |
| 14 | Institutional isolation: another college sees nothing | ID-004 | Tested | 14 |
| 15 | Ask AURA: plain questions answered only from what that person may see, with sources (local, no AI model) | AI-011, AI-017 | Tested | 1b |
| 16 | One search bar on every page: typos, related words, shortcuts, grouped results | ID-014, ID-004 | Tested | 1c |

### Changes made today for the demo set
- **SP-004:** completed. A coach's trial decision now reaches the student's inbox through the automation outbox (`db/035`, `lib/automation.ts`). Students can mute it in Settings. Tested in `tests/sports.test.ts`.
- **DH-012, CR-002, OP-002:** bracketed notes removed after review. Each note described what was built, not a missing part of the requirement, and each requirement is met by its linked tests.
- **LE-018:** stays partial. Only attendance-minimum scenarios are modelled.
- **Other partial or missing rows:** left for later.

## Before the demo (about 10 minutes, same morning)

**Which address to open:** http://127.0.0.1:3000, the same as `BETTER_AUTH_URL` in `.env`. Use it for the browser, the bookmarks and the driver page (`/driver`). Since 1 December (`demo/dec2-fixes`), http://localhost:3000 also signs in on the local development server, but keep to one address all day so sign-in cookies stay in one place. Any other address (the laptop's Wi-Fi IP, a phone on the same network) is refused with "Sign-in failed"; show phone views with the browser's device mode on the laptop.

Use Node 24 (`node -v`). Times in the demo data are relative to when it is loaded. Load it no more than a few hours before presenting. Use a database that is only for the demo: the integration tests expect the plain seed.

```bash
npm ci
```

```bash
NEXUS_LOCAL_DB_DIR=$HOME/nexus-demo-db NEXUS_LOCAL_DB_PORT=55433 npm run db:local
```

In a second terminal, with `.env` copied from `.env.example`, the port in its three database URLs changed from 55432 to 55433, `BETTER_AUTH_URL=http://127.0.0.1:3000`, a `BETTER_AUTH_SECRET` of 32 or more characters and `NEXUS_DEMO_SEED=1`:

```bash
npm run db:migrate && npm run db:seed && npm run db:seed-demo
```

Then load the fictional EEE buses, routes and stops (simulated only):

```bash
NEXUS_TRANSPORT_DEMO_SEED=1 npx tsx lib/transport/seed-demo.ts
```

Start the fictional demonstration in development mode. Production startup rejects simulation settings. Use an unused local port if another application is running. The loopback-only LOCAL_TEST flag permits the fictional driver rehearsal over HTTP. An authorized real driver deployment requires HTTPS. Production startup rejects these fixture flags. Keep them disabled for the real pilot:

```bash
NEXUS_TRANSPORT_SIMULATION_ENABLED=true NEXUS_TRANSPORT_LOCAL_TEST=1 npm run dev -- --hostname 127.0.0.1 --port 3000
```

A production build (`next build && next start`) cannot run this demo: production startup refuses the simulation and loopback driver settings on purpose (`lib/transport/test-environment.ts`), so step 0 and step 0b would be missing. Development mode is the way to present, with Turbopack (the default; do not add `--webpack`). Under `--webpack` the development server intermittently failed pages with "Unexpected end of JSON input" or "Manifest file is empty" while it rewrote its build files; on 1 December the same rehearsal under Turbopack passed 19/19 at 1366 × 768 and 390 × 844 with no server errors. `next.config.ts` hides the Next.js badge.

Once it says Ready, compile every walkthrough page in one go (under a minute; every line should say `ok`; if any says FAIL, run it again):

```bash
npx tsx scripts/warm-demo.ts http://127.0.0.1:3000
```

In a third terminal, start the automation worker so inbox notices arrive (result published, correction decided, team selection):

```bash
npm run worker
```

To rehearse every step at 390 × 844 and 1366 × 768, configure local runtime, migration and worker database URLs, then run the command below. It creates one separate fictional database for each viewport, applies migrations twice and all three documented seeds, starts the worker, and starts its own development server. Stop any other server on the chosen port first. These databases are kept for inspection, and are separate from the normal integration-test database:

```bash
NEXUS_DEMO_SEED=1 NEXUS_DEMO_PORT=3042 node --import tsx scripts/rehearse-demo.ts
```

### On demo day, before the audience arrives (a person must do these)
1. Load a clean demo database with the commands above (a fresh data directory), then start the development server and the worker.
2. Warm it up: run `npx tsx scripts/warm-demo.ts http://127.0.0.1:3000`, then sign in once as each demo person and open each page the walkthrough uses (Today, Timetable, My Bus, Transport, Grading, Certificates, Careers, Facilities, Principal Today). The development server builds each page and action on its first use, which can take 10–20 seconds; after that they respond in seconds and stay compiled for the day. Do not restart the server after warming up (a restart means warming up again).
3. Do not start the walkthrough's first trip during the warm-up: step 0 starts the Cedar line trip, and a trip can be started once.
3b. In each tab you present from (step 5 uses a fresh tab per person), press **Not now** on the "Get NEXUS as an app" banner once, before the first click. It hides the banner for that tab, so pages no longer jump down a moment after they open (a click made during that jump can miss).
4. During the demo, if a click does nothing for a few seconds, or the sign-in or driver page shows a blank page or a red error, press Ctrl+R (Cmd+R on a Mac) once; the page then opens normally. Do not retype the password repeatedly (20 tries a minute trips the sign-in limit). Both came from the `--webpack` development server rewriting its build files mid-walkthrough; Turbopack and the warm-up avoid it, and the refresh is the fallback.
5. Use a fresh tab for each person rather than one long tab, and keep the direct class bookmark on http://127.0.0.1:3000.
6. Keep enrollment codes and PINs off the projector.

Sign in at http://127.0.0.1:3000/login. Accounts use `<alias>@nexus.example.invalid` with the local-only password in `scripts/fixtures.ts`.

| Alias | Person | Role |
| --- | --- | --- |
| `student` | Asha Sen | Student, ECE, Section A; rides the Cedar line from Fern Square |
| `replacement` | Rohan Roy | Transport office (also a teacher) |
| `faculty` | Riya Rao | Teacher of Introduction to Programming, ECE XI football coach |
| `hod` | Dev Iyer | ECE department head |
| `admin` | Mira Bose | Institution office |
| `principal` | Leela Varma | Principal |
| `tenant` | Ira Mehta | Student at another fictional college |

Open a second browser profile or private window for the public verification page in step 10.

## Click-by-click

**0. The bus (transport office, then student) — open with this**
- Sign in as `replacement` and choose the **Transport office** workspace (Transport). Under dated trips, find **Fictional Cedar line · 2026-12-02 07:20 · Simulated** and press **Start trip**.
- Open **Publish fictional position** on that trip: latitude `12.25`, longitude `76.62`, speed `28`, then **Publish simulated location**. It answers "Simulation report: accepted."
- Sign in as `student` and open **Transport** (second in the bottom bar). **My bus** shows Fictional Bus 1, "Simulated · Fictional trip, not real bus tracking", the distance to Fern Square, "Your bus is estimated about 5 minutes away" and the expected time at each stop.
- Point out: the real pilot uses the driver's phone (NEXUS Driver) instead of this button; it stays off until SIT approves live tracking. If a class teacher views Asha's first class on a morning the bus was delayed and she boarded, they see a "Bus delayed this morning" note — context only, the mark is theirs.

**1. Student morning (student)**
- Sign in as `student`. Today shows the next class in Room 101, "Lab 3 · Signals and sampling", attendance and the at-a-glance counts.
- Point out: every number comes from records; attendance shows 0/1 because Asha was marked absent this morning.

**1b. Ask AURA (student)**
- Open **AURA → Ask AURA a question in plain words** and ask "What's due this week and where is my lab?".
- It lists Lab 3 with its deadline and the next classes with rooms, each with its source.
- Ask "How do I get a bonafide letter?". It quotes the approved "Letters and certificates" policy with its version and offers **Request a letter**.
- Point out: there is no AI model here. A student in another section asking the same question sees only their own section's work (shown in step 14's spirit and in the tests).

**1c. Search (student)**
- Open **Search** and type "assessment". It finds the "Internal assessment circular" and the "Internal assessment week" date in one list, each linking to its own page.

**2. Submit work (student)**
- Open **Lab 3 · Signals and sampling**, enter a short answer and submit.
- Point out: the submission is final and timestamped in Asia/Kolkata.

**3. Fix an attendance mark (student)**
- Go to **Timetable** and open this morning's Introduction to Programming class. It shows "Your attendance: absent".
- Choose **Request an attendance correction**, write "I was present and signed late", then **Send correction request**.
- Open **Attendance details and what-if** from Today to show the planning view.

**4. Campus life (student)**
- **Sports:** ECE XI has trials open. Choose **Request a trial**.
- **Opportunities:** the "Graduate engineer · campus drive" card says it is only for ECE students. Choose **Track**.
- **Careers:** under the drive, open **Mark as submitted**, write a statement and choose **Submit application**.
- **Rooms, labs and library:** request ECE Lab 2 tomorrow evening with purpose "Robot build", 4 people expected, supervising teacher Riya Rao, then **Request booking**.
- **Service requests** (from Today, "Request an enrollment letter"): enter "Bonafide letter for a bank account" and choose **Submit request**.

**5. Teacher (faculty)**
- Sign in as `faculty`. Mission control shows "2 submissions awaiting evaluation": Lab 2 from the demo data and the Lab 3 Asha just submitted. It also shows today's classes.
- Choose **Go to evaluation queue**, open Asha's Lab 2, enter marks and feedback, save, then publish.
- Point out: students see marks only after publication; corrections need a reason.

**6. Teacher decides (faculty)**
- **Timetable → Attendance correction requests:** accept Asha's request with the reason "Register signature verified". It leaves the queue.
- **Sports:** on ECE XI, open **Decide trial: Asha Sen**, keep **Select**, reason "Quick and composed", then **Record decision**.
- **Outcomes:** CO1 is approved; CO2 waits for the HOD. Under "Tag assessments", tag Lab 2 with CO1.
- **Rooms, labs and library:** find the "Robot build" request you supervise. Keep **Endorse**, give the reason "I will supervise the fictional robot build", and choose **Send to the office**. The office can approve only after the supervisor endorses.

**7. Department head (hod)**
- Sign in as `hod`. Open **Outcomes**. Approve CO2 with the reason "Measurable".
- Show **Attainment · Introduction to Programming · Section A**: CO1 is assessed, attained and has a level. Programme outcomes follow from the mapping. Point out the rule stated at the top.
- Optional: the department home shows faculty, sections, results and attendance by section.

**8. Student sees the results (student)**
- Sign in as `student`.
- The inbox shows "Result published: Lab 2 · Sorting algorithms", "Attendance correction accepted" and "You were selected for ECE XI". This needs the worker running.
- **Sports:** the league table shows ECE XI 2–1 against Mechanical XI.
- Open this morning's class from Today: "Your attendance: present", with the teacher's decision and reason under Attendance corrections.

**9. Office queue (admin)**
- Sign in as `admin`. **Service requests:** open the bonafide request, **Start review**, enter the outcome "Letter is ready at the academic office", then **Record outcome**.

**10. Certificates (admin, then the public)**
- **Certificates:** choose Asha Sen, **Prepare draft**, check the sources listed, **Issue certificate**, confirm **Issue**. Copy the 12-character verification code.
- In the private window, open `/verify` and enter the code. It shows the type, institution, date, status and initials only.

**11. Placement drive (admin)**
- **Careers → Placement-drive applicants:** Asha's application shows her statement. Record **Shortlisted** with the note "Interview on Monday".
- Then record **Offer recorded** with the note "Offer letter issued". The department summary counts it.

**12. Lab booking (admin)**
- **Rooms, labs and library:** approve Asha's ECE Lab 2 request with the reason "Lab assistant on duty".
- Point out: approval is refused automatically if a class or another booking holds the room.

**13. Principal (principal)**
- Sign in as `principal`. Show departments compared, academic progress by cohort, campus operations, room use and quality indicators. Each indicator states its definition and limitation.
- **Decision simulation:** try a 75% and an 85% attendance minimum. Point out that it changes nothing.

**14. Isolation (tenant)**
- Sign in as `tenant` (Westhaven College). Show that none of Northfield's students, outcomes, sports or applications appear.

**0b. Driver phone (stationary demonstration only)**
- In Transport office, open **Set up a NEXUS Driver phone**, select Fictional Bus 1 and its assigned Fictional Demo driver, and issue a one-time enrollment code with a fictional four-digit PIN.
- On the separate driver device at `/driver`, select English, bind the phone with the code and unlock with the PIN. Show the assigned active bus and route. Keep enrollment codes and PINs off presentation screenshots.
- This is a fictional enrollment and simulated trip, and provides no evidence of live GPS operation.

## What to say about status
- The full step-by-step rehearsal (`scripts/rehearse-demo.ts`, all 19 steps including driver enrollment) passed on 1 December on fresh fictional demo databases at 390 × 844 and at 1366 × 768. At 1366 one link (Today → the class on the timetable) did not open within 20 seconds on the development server, and the rehearsal opened its address instead; see `docs/NEXUS_ENGINEERING_LEDGER.md`.
- Transport is simulated: no phone has reported a real bus position, and live tracking, push alerts and map tiles are off until approved. Everything shown is also functionally tested on a fresh local PostgreSQL database. The latest run is recorded in `docs/NEXUS_ENGINEERING_LEDGER.md` and `docs/evidence/test-run.json`.
- It is not hosted, not connected to SIT systems, and not validated with SIT staff or students.
- AURA answers from records; no live AI model is connected until a key with a spending cap is approved.
- Notifications are in-app only.

## If something goes wrong
- **Titles with random codes (like "Automation 3f2a91c0…") appear:** the database has been used for automated tests, which leave such records behind. Use a separate data directory for the demo, as above, and never run `npm test` or Playwright against it. `npm run db:seed-demo` warns when it finds them.
- **A step fails:** reload the database with the commands above. The demo data is idempotent but is not reset by a second run, so start from a clean data directory for a full rehearsal.
- **Classes show as finished or missing:** the demo data was loaded too long ago. Reload it.
