// covers: SA-001, FC-001, DH-001, LE-001, TO-001, TR-001
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { nextClasses, teacherDays } from "../lib/academic-day";
import { academicSnapshot } from "../lib/academic-snapshot";
import { offerings, studentAssignmentSummaries } from "../lib/assignments";
import { hodInsights } from "../lib/attendance-insights";
import { db } from "../lib/db";
import { homeView } from "../lib/home";
import { riderStop } from "../lib/home-bus";
import { dayPulse, driverHome, leaderHome, pulseWords, teacherHome, transportHome } from "../lib/home-staff";
import { studentDay, studentHome, studentMain } from "../lib/home-student";
import type { Role, Scope } from "../lib/scope";
import { shellFacts } from "../lib/shell";
import { studentFacts } from "../lib/student-facts";
import { clockTime } from "../lib/time-format";
import { groupByDue } from "../lib/todo";
import { collegeBranding } from "../lib/institution-profile";
import { consentNeeded, NOTICE } from "../lib/consent";
import { unreadNotices } from "../lib/connected";
import { walkthroughDue } from "../lib/guide";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { retireService } from "../lib/transport/retire-service";
import { myWork } from "../lib/work";

// Every role's home against PostgreSQL, in a fictional college of its own: what the main card and the lines say, that they equal the pages
// they open, and that another role, another college or an ended membership gets nothing.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tz = "Asia/Kolkata", i = randomUUID(), elsewhere = randomUUID(), tag = i.slice(0, 8);
const id = { department: randomUUID(), other: randomUUID(), scheme: randomUUID(), term: randomUUID(), section: randomUUID(), room: randomUUID(), signals: randomUUID(), maths: randomUUID(), foreign: randomUUID() };
const roles: Record<string, Role> = { asha: "student", left: "student", riya: "faculty", dev: "hod", mira: "admin", leela: "principal", bus: "transport", ravi: "driver", tara: "driver", gone: "admin" };
const who = (name: string, role = roles[name], institution = i): Scope => ({ institution, account: `home-${name}-${tag}`, role });
const q = (sql: string, values: unknown[] = []) => owner.query(sql, values);

/** A class of `offering`, from `from` to `to` minutes from now. */
async function lesson(offering: string, from: number, to: number, state = "published", reason: string | null = null) {
  const session = randomUUID();
  await q(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,change_reason)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()+make_interval(secs=>$7),now()+make_interval(secs=>$8),'[)'),$9,$5,now(),$10)`, [i, session, offering, id.section, who("riya").account, id.room, from * 60, to * 60, state, reason]);
  return session;
}
/** Minutes from now to a clock time today in India, for tests about "today" that must hold at any hour. */
const until = (clock: string) => (Date.parse(`${new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short" }).format(new Date())}T${clock}:00+05:30`) - Date.now()) / 60_000;
/** Runs `change`, looks, and puts everything back, so each test starts from the same quiet college. */
async function during<T>(change: () => Promise<unknown>, look: () => Promise<T>, undo: string[]) {
  try { await change(); return await look(); } finally { for (const sql of undo) await q(sql, [i]); }
}
const noClasses = ["DELETE FROM class_attendance_mark WHERE institution_id=$1", "DELETE FROM class_attendance_revision WHERE institution_id=$1", "DELETE FROM class_session WHERE institution_id=$1"];

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  await q(`INSERT INTO institution (id,name,timezone) VALUES ($1,$3,$4),($2,$5,$4)`, [i, elsewhere, `Fictional Home College ${tag}`, tz, `Fictional Other College ${tag}`]);
  await q("INSERT INTO department (institution_id,id,name) VALUES ($1,$2,'Fictional Electrical'),($1,$3,'Fictional Civil')", [i, id.department, id.other]);
  await q("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,'Fictional Scheme')", [i, id.scheme]);
  await q("INSERT INTO academic_term (institution_id,id,scheme_id,name) VALUES ($1,$2,$3,'Term 1')", [i, id.term, id.scheme]);
  await q("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,'EEE A')", [i, id.section]);
  await q("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Room 5','room','Fictional block')", [i, id.room]);
  for (const [offering, department, name] of [[id.signals, id.department, "Fictional Signals"], [id.maths, id.department, "Fictional Maths"], [id.foreign, id.other, "Fictional Surveying"]]) {
    await q("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, offering, department, name]);
    await q("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$2,$3,$4)", [i, offering, id.section, id.term]);
  }
  for (const [name, role] of Object.entries(roles)) {
    const { account } = who(name);
    await q(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)`, [account, `Fictional ${name}`, `${account}@nexus.example.invalid`]);
    await q("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,$3,$4)", [i, account, role, role === "hod" ? id.department : null]);
  }
  for (const [offering, name] of [[id.signals, "asha"], [id.maths, "asha"], [id.foreign, "left"], [id.signals, "riya"], [id.maths, "riya"], [id.foreign, "riya"]])
    await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,$4)", [i, offering, who(name).account, roles[name]]);
  await q("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=ANY($2)", [i, [who("left").account, who("gone").account]]);
});
after(async () => {
  try {
    await q("UPDATE transport_route SET published_revision=NULL WHERE institution_id=$1", [i]);
    for (const table of ["notification", "job", "transport_trip", "transport_schedule", "transport_route_stop", "transport_route_revision", "transport_stop", "transport_route", "transport_vehicle", "class_attendance_mark",
      "class_attendance_revision", "class_session", "calendar_entry", "submission", "assignment", "consent_record", "guide_walkthrough", "staff_join_request", "case_record", "audit_event", "notice", "roster", "offering", "course", "campus_resource",
      "section", "academic_term", "academic_scheme", "membership", "department"]) await q(`DELETE FROM ${table} WHERE institution_id=ANY($1::uuid[])`, [[i, elsewhere]]).catch(error => { if ((error as { code?: string }).code !== "42P01") throw error; });
    await q("DELETE FROM institution WHERE id=ANY($1::uuid[])", [[i, elsewhere]]);
    await q('DELETE FROM "user" WHERE id=ANY($1)', [Object.keys(roles).map(name => who(name).account)]);
  } finally { await owner.end(); await db.end(); }
});

test("each role's home answers only that role, in its own college, while the membership lasts", async () => {
  const views: [string, (s: Scope) => Promise<unknown>][] = [["asha", s => studentHome(s, tz)], ["riya", s => teacherHome(s, tz)], ["dev", s => leaderHome(s)], ["mira", s => leaderHome(s)], ["leela", s => leaderHome(s)],
    ["bus", s => transportHome(s)], ["ravi", s => driverHome(s, tz)]];
  for (const [name, view] of views) {
    assert.ok(await view(who(name)), name);
    for (const [other, role] of Object.entries(roles)) if (role !== roles[name] && !(["hod", "admin", "principal"].includes(role) && ["hod", "admin", "principal"].includes(roles[name]))) assert.equal(await view(who(other)), null, `${other} on ${name}'s home`);
  }
  await during(async () => { await lesson(id.signals, until("12:00"), until("12:30")); await lesson(id.foreign, until("13:00"), until("13:30")); }, async () => {
    assert.equal((await studentDay(who("asha"))).classes.length, 1);
    assert.deepEqual(await studentDay(who("left")), { classes: [], holiday: null, subjects: [], scheduled: false, pickStop: false }, "a student who left");
    assert.deepEqual((await studentDay(who("asha", "student", elsewhere))).classes, [], "another college");
    assert.equal((await studentHome(who("asha", "student", elsewhere), tz))!.main.title, "You are in", "nothing of the first college");
    assert.equal(await dayPulse(who("asha", "hod")), null, "a role the person does not hold");
    assert.equal(await dayPulse(who("dev", "hod", elsewhere)), null);
    assert.equal((await dayPulse(who("dev")))!.classes, 1, "the head of one department does not count another's class");
    assert.equal((await dayPulse(who("mira")))!.classes, 2);
    assert.equal(await dayPulse(who("gone")), null, "an office person whose role ended");
    assert.equal((await transportHome(who("asha", "transport")))!.main.title, "No trips today");
  }, noClasses);
});

test("student: the next class is the timetable's, a cancelled one is said and never shown as next, a holiday is skipped", async () => {
  const quiet = (await studentHome(who("asha"), tz))!;
  assert.deepEqual([quiet.main.title, quiet.items], ["Timetable not published yet", []]);
  await during(async () => { await lesson(id.signals, -600, -540, "conducted"); await lesson(id.signals, 3000, 3060); await lesson(id.maths, 3100, 3160); await lesson(id.signals, 9000, 9060); }, async () => {
    const day = await studentDay(who("asha")), next = await nextClasses(who("asha")), ahead = day.classes.filter(c => c.start > new Date());
    assert.deepEqual(ahead.map(c => [c.id, c.course, c.section, c.room, c.teacher, +c.start, +c.finish]), next.map(c => [c.id, c.course, c.section, c.room, c.teacher, +c.start, +c.finish]), "the same classes as the timetable");
    const view = (await studentHome(who("asha"), tz))!;
    assert.equal(view.main.title, "Fictional Signals");
    assert.match(view.main.action!.href, new RegExp(`session=${next[0].id}#class-details$`));
  }, noClasses);
  await during(async () => { await lesson(id.signals, -30, 30); await lesson(id.maths, 5, 20, "cancelled", "Fictional reason"); }, async () => {
    const view = (await studentHome(who("asha"), tz))!;
    assert.deepEqual([view.main.eyebrow, view.main.title, view.main.live], ["Class now", "Fictional Signals", true]);
    assert.equal(view.items[0].what, "Fictional Maths class cancelled");
  }, noClasses);
  // Home carries the classes of today and tomorrow, and the next one that is held, so the holiday is tomorrow at any hour of the night.
  const tomorrow = until("10:00") + 1440;
  await during(async () => { await lesson(id.signals, tomorrow, tomorrow + 60); await lesson(id.signals, tomorrow + 1440, tomorrow + 1500);
    await q("INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) SELECT $1,gen_random_uuid(),'Fictional holiday','holiday',d,d,$2 FROM (SELECT (now() AT TIME ZONE $3)::date+1 AS d) x", [i, who("mira").account, tz]);
  }, async () => {
    const day = await studentDay(who("asha")), view = (await studentHome(who("asha"), tz))!;
    assert.equal(day.classes.find(c => c.start.getTime() < Date.now() + (tomorrow + 100) * 60_000)?.holiday, "Fictional holiday");
    const shown = day.classes.find(c => view.main.action!.href.includes(c.id))!;
    assert.equal(shown.holiday, null, "the class after the holiday is the next one");
  }, [...noClasses, "DELETE FROM calendar_entry WHERE institution_id=$1"]);
});

test("student: an exam that is on now comes before a class of another section at the same time", () => {
  const now = new Date(), at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
  const lessonNow = { id: "c", offering_id: "o", course: "Fictional Maths", section: "EEE B", room: "Room 5", teacher: "Fictional riya", substitute: null, start: at(-30), finish: at(30), holiday: null };
  const sitting = { id: "e", state: "published", course: "Fictional Signals", start: at(-10), finish: at(50), room: "Hall 1" } as unknown as Parameters<typeof studentMain>[0]["sittings"][number];
  const main = studentMain({ day: { classes: [lessonNow], holiday: null, subjects: ["o"], scheduled: true, pickStop: false }, sittings: [sitting], now, timezone: tz, query: "" });
  assert.deepEqual([main.eyebrow, main.title], ["Exam now", "Fictional Signals exam"]);
});

test("student: a prompt says what My academics says, from the student's own marks", async () => {
  await during(async () => {
    for (let n = 1; n <= 20; n++) {
      const session = await lesson(id.signals, -n * 1440, -n * 1440 + 30, "conducted");
      await q("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, session, who("riya").account]);
      await q("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [i, session, who("asha").account, n <= 3 ? "absent" : "present"]);
    }
    await lesson(id.signals, 60, 120);
    await q(`INSERT INTO attendance_minimum (institution_id,revision,percent,actor_id) VALUES ($1,1,85,$2)`, [i, who("mira").account]);
  }, async () => {
    const view = (await studentHome(who("asha"), tz))!;
    // The next class is said on its own card, with the college's own minimum, and not once more in the list.
    assert.deepEqual([view.main.title, view.main.verdict, view.items], ["Fictional Signals", { text: "Don't miss it: 85.0% now", tone: "warn" }, []]);
    // Another subject comes first now: this one is then a line of the list.
    await lesson(id.maths, 10, 40);
    const other = (await studentHome(who("asha"), tz))!;
    assert.deepEqual([other.main.title, other.main.verdict], ["Fictional Maths", { text: "No attendance marked yet", tone: "plain" }], "nothing is invented");
    assert.match(other.items[0].what, /^You can't miss Fictional Signals (today|tomorrow)$/);
    assert.equal(other.items[0].why, "One miss takes you to 80.9%");
    // A lower minimum of the college's own turns the same record into room to miss.
    await q("INSERT INTO attendance_minimum (institution_id,revision,percent,actor_id) VALUES ($1,2,75,$2)", [i, who("mira").account]);
    await q("DELETE FROM class_session WHERE institution_id=$1 AND offering_id=$2", [i, id.maths]);
    assert.deepEqual((await studentHome(who("asha"), tz))!.main.verdict, { text: "You can miss 2 more", tone: "ok" });
  }, [...noClasses, "DELETE FROM attendance_minimum WHERE institution_id=$1"]);
});

test("teacher: the class that waits for attendance is the main thing, until it is marked", async () => {
  await during(async () => { await lesson(id.signals, -30, 30); await lesson(id.maths, -3000, -2940); await lesson(id.foreign, -4500, -4440); }, async () => {
    const view = (await teacherHome(who("riya"), tz))!;
    assert.deepEqual([view.main.eyebrow, view.main.title, view.main.action!.label], ["Class now", "Fictional Signals, EEE A", "Take attendance"]);
    // The third class has nobody on the roll now, so it is no task (the attendance page's rule).
    assert.match(view.items[0].what, /^Fictional Maths, EEE A has no attendance$/);
    await q("UPDATE class_session SET state='conducted' WHERE institution_id=$1", [i]);
    const done = (await teacherHome(who("riya"), tz))!;
    assert.deepEqual([done.main.title, done.items], ["No classes coming up", []]);
  }, noClasses);
});

test("teacher: a class another teacher covers is not their class now or next; it is the covering teacher's", async () => {
  await during(async () => {
    const covered = await lesson(id.signals, -30, 30), leave = randomUUID();
    await lesson(id.maths, 3000, 3060);
    await q(`INSERT INTO staff_leave (institution_id,id,account_id,department_id,kind,starts_on,ends_on,reason,needs_principal,state,requested_by,hod_by,hod_at)
      VALUES ($1,$2,$3,$4,'Casual',current_date-1,current_date+1,'Fictional',false,'approved',$3,$5,now())`, [i, leave, who("riya").account, id.department, who("dev").account]);
    await q("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'faculty')", [i, who("dev").account]);
    await q("INSERT INTO class_substitution (institution_id,session_id,leave_id,substitute_id,assigned_by) VALUES ($1,$2,$3,$4,$4)", [i, covered, leave, who("dev").account]);
  }, async () => {
    const away = (await teacherHome(who("riya"), tz))!, cover = (await teacherHome(who("dev", "faculty"), tz))!;
    assert.deepEqual([away.main.eyebrow, away.main.title, away.items], ["Next class", "Fictional Maths, EEE A", []]);
    assert.deepEqual([cover.main.eyebrow, cover.main.title, cover.main.action!.label], ["Class now", "Fictional Signals, EEE A", "Take attendance"]);
  }, ["DELETE FROM class_substitution WHERE institution_id=$1", "DELETE FROM staff_leave WHERE institution_id=$1", "DELETE FROM membership WHERE institution_id=$1 AND role='faculty' AND account_id LIKE 'home-dev-%'", ...noClasses]);
});

test("leaders: what waits comes first, several of one kind are one line, and unmarked classes equal the department page", async () => {
  const quiet = (await leaderHome(who("dev")))!;
  assert.deepEqual([quiet.main.eyebrow, quiet.items.map(x => x.key)], ["First today", []], "the timetable still has to be published");
  assert.equal(quiet.main.title, "Publish the weekly timetable");
  await during(async () => {
    await lesson(id.signals, until("00:00"), until("00:01")); await lesson(id.maths, 3000, 3060); await lesson(id.foreign, until("00:02"), until("00:03"));
    for (const n of [1, 2]) await q("INSERT INTO case_record (institution_id,id,kind,title,body,subject_id,opened_by) VALUES ($1,gen_random_uuid(),'facility',$2,'Fictional',$3,$3)", [i, `Fictional repair ${n}`, who("asha").account]);
  }, async () => {
    const pulse = (await dayPulse(who("dev")))!, page = (await hodInsights(who("dev")))!;
    assert.equal(pulse.unmarked, page.unmarked.reduce((n, t) => n + t.classes.length, 0));
    const hod = (await leaderHome(who("dev")))!;
    assert.deepEqual([pulse.unmarked, hod.main.title, hod.main.action!.label], [1, "1 class not marked today", "See the classes"]);
    const office = (await leaderHome(who("mira")))!;
    assert.deepEqual([office.main.title, office.main.detail, office.main.action!.label], ["2 cases to look at", "Yours, or with no owner yet", "Open cases"]);
    assert.equal((await myWork(who("mira"), "q")).filter(w => w.source === "Case").length, 2);
    assert.equal((await leaderHome(who("leela")))!.main.title, "Nothing is waiting for you");
  }, [...noClasses, "DELETE FROM case_record WHERE institution_id=$1"]);
  assert.equal(pulseWords({ classes: 14, held: 9, marked: 8, done: 8, unmarked: 1, scheduled: true, holiday: null }), "14 classes today. 9 are over, 8 with attendance taken.");
  assert.equal(pulseWords({ classes: 0, held: 0, marked: 0, done: 0, unmarked: 0, scheduled: true, holiday: "Founders' day" }), "Today is a holiday: Founders' day.");
  assert.equal(pulseWords({ classes: 1, held: 0, marked: 0, done: 0, unmarked: 0, scheduled: true, holiday: null }), "1 class today, not over yet.");
});

test("transport office and driver: today's trip, only the driver's own, only in a mode that is switched on", async () => {
  const was = process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED, desk = who("bus");
  const route = await changeTransportCatalog(desk, { operation: "create-route", code: `R${tag}`, title: "Fictional route 4", direction: "inbound" });
  await changeTransportCatalog(desk, { operation: "publish-stops", route, expected: 0, stops: [{ label: "Main Gate", offset: 0, lat: 12.3, lon: 76.6 }, { label: "College", offset: 25, lat: 12.31, lon: 76.61 }] });
  const vehicle = await changeTransportCatalog(desk, { operation: "create-vehicle", title: "Bus 4", seats: 30, capacity: 35 });
  const schedule = await changeTransportCatalog(desk, { operation: "create-schedule", route, vehicle, weekday: 3, departure: "07:00" });
  await q(`INSERT INTO transport_trip (institution_id,id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,state,created_by,driver_id)
    VALUES ($1,gen_random_uuid(),$2,$3,1,$4,(now() AT TIME ZONE 'Asia/Kolkata')::date,least(now()+interval '5 minutes',(((now() AT TIME ZONE 'Asia/Kolkata')::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata')-interval '1 second'),'simulated','scheduled',$5,$6)`, [i, schedule, route, vehicle, who("bus").account, who("ravi").account]);
  try {
    process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED = "false";
    assert.equal((await driverHome(who("ravi"), tz))!.main.title, "No trip for you", "practice trips are off");
    process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED = "true";
    const mine = (await driverHome(who("ravi"), tz))!.main;
    assert.deepEqual([mine.title, mine.action!.href], ["Fictional route 4", "/driver"]);
    assert.match(mine.detail, /^Bus 4 · leaves Today, .* · practice trip$/);
    const count = async () => (await driverHome(who("ravi"), tz))!.figures!.map(x => x.value);
    assert.deepEqual(await count(), [0, 1, 0], "on the road, still to start, finished");
    await q("UPDATE transport_trip SET state='completed',started_at=now(),ended_at=now() WHERE schedule_id=$1", [schedule]);
    assert.deepEqual([await count(), (await driverHome(who("ravi"), tz))!.main.title], [[0, 0, 1], "Your trips today are done"]);
    await q("UPDATE transport_trip SET state='scheduled',started_at=NULL,ended_at=NULL WHERE schedule_id=$1", [schedule]);
    assert.equal((await driverHome(who("tara"), tz))!.main.title, "No trip for you", "another driver of the college");
    assert.equal((await driverHome(who("bus", "driver"), tz))!.main.title, "No trip for you", "somebody who is not a driver here");
    // The morning trip was never started: in the afternoon the driver's next trip is the one still to come.
    const early = await changeTransportCatalog(desk, { operation: "create-schedule", route, vehicle, weekday: 3, departure: "05:00" });
    await q(`INSERT INTO transport_trip (institution_id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,state,created_by,driver_id)
      VALUES ($1,$2,$3,1,$4,(now() AT TIME ZONE 'Asia/Kolkata')::date,now()-interval '9 hours','simulated','scheduled',$5,$6)`, [i, early, route, vehicle, who("bus").account, who("ravi").account]);
    assert.equal((await driverHome(who("ravi"), tz))!.main.detail, mine.detail);
    await q("DELETE FROM transport_trip WHERE schedule_id=$1", [early]);
    const office = (await transportHome(who("bus")))!.main;
    assert.deepEqual([office.eyebrow, office.title, office.detail], ["Today's practice trips", "1 trip still to start", "None has started yet"]);
  } finally { if (was === undefined) delete process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED; else process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED = was; }
});

test("the page frame reads its facts in one query, each equal to the function that owns it", async () => {
  await q("UPDATE institution SET consent_required=true WHERE id=$1", [i]);
  const same = async (s: Scope) => { const facts = await shellFacts(s);
    assert.deepEqual(facts, { consent: await consentNeeded(s), branding: await collegeBranding(s), unread: await unreadNotices(s), tour: await walkthroughDue(s) }); return facts; };
  assert.deepEqual([(await same(who("asha"))).consent, (await same({ ...who("asha") })).tour], [true, true]);
  await q("INSERT INTO consent_record (institution_id,account_id,notice_version) VALUES ($1,$2,$3)", [i, who("asha").account, NOTICE.version]);
  assert.equal((await same({ ...who("asha") })).consent, false);
  assert.deepEqual([(await same(who("left"))).tour, (await same(who("asha", "student", elsewhere))).branding], [false, null], "an ended membership and another college");
  assert.ok((await homeView(who("asha"), tz)).main.title);
});

test("moving a class early with its old subjects retired hides nothing while they are still taught", async () => {
  const next = randomUUID();
  await during(async () => {
    for (let n = 1; n <= 4; n++) {
      const session = await lesson(id.signals, -n * 1440, -n * 1440 + 30, "conducted");
      await q("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, session, who("riya").account]);
      await q("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [i, session, who("asha").account, n === 1 ? "absent" : "present"]);
    }
    await lesson(id.signals, 60, 120);
    await q("INSERT INTO attendance_minimum (institution_id,revision,percent,actor_id) VALUES ($1,1,75,$2)", [i, who("mira").account]);
  }, async () => {
    const seen = async () => { const [home, page, own] = await Promise.all([studentHome(who("asha"), tz), academicSnapshot(who("asha"), tz), offerings(who("asha"))]);
      return { verdict: home!.main.verdict?.text, subjects: page!.subjects.map(s => [s.course, s.percent]), closed: own.filter(o => o.retired).map(o => o.course) }; };
    const before = await seen();
    assert.deepEqual(before, { verdict: "Don't miss it: 75.0% now", subjects: [["Fictional Maths", null], ["Fictional Signals", "75.0"]], closed: [] });
    // The office moves the class today for a semester that starts in ten days, and ticks Retire for every old subject.
    await q("INSERT INTO academic_term (institution_id,id,scheme_id,name) VALUES ($1,$2,$3,'Term 2')", [i, next, id.scheme]);
    await q("UPDATE offering SET retired_at=now(),retired_by=$2 WHERE institution_id=$1 AND section_id=$3", [i, who("mira").account, id.section]);
    const { rows: [move] } = await q(`INSERT INTO semester_move (institution_id,section_id,from_term_id,to_term_id,last_day,first_day,retired,moved_by)
      VALUES ($1,$2,$3,$4,current_date+5,current_date+10,$5,$6) RETURNING id`, [i, id.section, id.term, next, [id.signals, id.maths], who("mira").account]);
    assert.deepEqual(await seen(), before, "the classes go on, and so do the figures and the warning");
    assert.deepEqual((await studentDay(who("asha"))).subjects.sort(), [id.signals, id.maths].sort());
    // Once the new semester has begun they are over; and a subject retired by hand is over at once.
    await q("UPDATE semester_move SET last_day=current_date-9,first_day=current_date-2 WHERE id=$1", [move.id]);
    assert.deepEqual((await seen()).closed.sort(), ["Fictional Maths", "Fictional Signals"]);
    await q("UPDATE semester_move SET last_day=current_date+5,first_day=current_date+10,retired=$2 WHERE id=$1", [move.id, [id.signals]]);
    assert.deepEqual((await seen()).closed, ["Fictional Maths"]);
  }, ["DELETE FROM semester_move WHERE institution_id=$1", "UPDATE offering SET retired_at=NULL,retired_by=NULL WHERE institution_id=$1", "DELETE FROM academic_term WHERE institution_id=$1 AND name='Term 2'",
    "DELETE FROM attendance_minimum WHERE institution_id=$1", ...noClasses]);
});

test("a student who joins today is not told that work closed before they came is overdue", async () => {
  await during(async () => {
    for (const [title, hours] of [["Fictional closed long ago", -72], ["Fictional closed after", -1], ["Fictional open", 30]] as const)
      await q("INSERT INTO assignment (institution_id,offering_id,title,description,deadline,max_marks,author_id,published_at) VALUES ($1,$2,$3,'Fictional',now()+make_interval(hours=>$4),10,$5,now()-interval '9 days')", [i, id.signals, title, hours, who("riya").account]);
  }, async () => {
    const overdue = async () => ({ home: (await studentHome(who("asha"), tz))!.items.map(x => x.what), late: groupByDue(await studentAssignmentSummaries(who("asha")), new Date()).overdue.map(a => a.title) });
    assert.deepEqual((await overdue()).late, ["Fictional closed after", "Fictional closed long ago"], "someone who was there from the start");
    await q(`INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id,state,decided_by,decided_at)
      VALUES ($1,$2,'Fictional asha','FIC00001',5,$3,$4,'approved',$5,now()-interval '2 hours')`, [i, who("asha").account, id.section, id.term, who("mira").account]);
    const joined = await overdue(), groups = groupByDue(await studentAssignmentSummaries(who("asha")), new Date());
    assert.deepEqual(joined.late, ["Fictional closed after"], "what closed after they came is still theirs");
    assert.deepEqual(groups.before.map(a => a.title), ["Fictional closed long ago"], "it can still be read");
    assert.ok(joined.home.length === 1 && /^Fictional open is due (today|tonight|tomorrow|on \w+)$/.test(joined.home[0]), joined.home.join());
    await q("DELETE FROM assignment WHERE institution_id=$1 AND title='Fictional open'", [i]);
    assert.deepEqual((await overdue()).home, ["Fictional closed after is overdue"], "said once nothing else is left to do");
  }, ["DELETE FROM signup_request WHERE institution_id=$1", "DELETE FROM assignment WHERE institution_id=$1"]);
});

test("the bus stands on home all day, from the college's list or from a chosen route stop, and then says the next day", async () => {
  const desk = who("bus"), bus = randomUUID(), stop = randomUUID(), second = randomUUID(), line = async () => (await studentHome(who("asha"), tz))!.facts!.find(f => f.key === "bus") ?? null;
  const soon = new Date(Date.now() + 2 * 3_600_000), gone = new Date(Date.now() - 2 * 3_600_000), wall = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  assert.equal(await line(), null, "no stop, no line");
  try {
    // The college's own list, with no weekly service behind it: every day but Sunday.
    await q("INSERT INTO transport_bus (institution_id,id,code,area) VALUES ($1,$2,'F1','Fictional area')", [i, bus]);
    await q("INSERT INTO transport_bus_stop (institution_id,id,bus_id,stop_order,label,pickup_time) VALUES ($1,$2,$3,1,'Fern Square',$4)", [i, stop, bus, wall(soon)]);
    await q("INSERT INTO transport_bus_rider (institution_id,bus_id,stop_id,name,kind,account_id,source) VALUES ($1,$2,$3,'Fictional asha','student',$4,'self')", [i, bus, stop, who("asha").account]);
    const listed = (await line())!, rider = (await riderStop(who("asha")))!;
    assert.deepEqual([listed.what.replace(/ (tomorrow|\w+day)/, ""), rider.from, rider.bus], ["Bus from Fern Square", "list", "F1"]);
    assert.ok(rider.next!.at > new Date() && clockTime(rider.next!.at, tz) === clockTime(soon, tz) && listed.value === clockTime(soon, tz));
    // Its time today is over: the next day's, never yesterday's and never a Sunday.
    await q("UPDATE transport_bus_stop SET pickup_time=$2 WHERE id=$1", [stop, wall(gone)]);
    const later = (await riderStop(who("asha")))!.next!, dayOf = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(d);
    assert.ok(later.at > new Date() && dayOf(later.at) !== "Sun" && +later.at - Date.now() < 48 * 3_600_000);
    // A holiday on that day: the bus after it.
    await q("INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) VALUES ($1,gen_random_uuid(),'Fictional holiday','holiday',($2::timestamptz AT TIME ZONE $3)::date,($2::timestamptz AT TIME ZONE $3)::date,$4)", [i, later.at, tz, who("mira").account]);
    assert.ok((await riderStop(who("asha")))!.next!.at > later.at);
    await q("DELETE FROM calendar_entry WHERE institution_id=$1", [i]);
    await q("UPDATE transport_bus_stop SET pickup_time=NULL WHERE id=$1", [stop]);
    assert.deepEqual(await line(), { key: "bus", what: "Bus from Fern Square", value: "No time set yet", href: listed.href });
    await q("DELETE FROM transport_bus_rider WHERE institution_id=$1", [i]);
    assert.equal(await line(), null);
    // A stop picked on a published route: the same line, and My academics says the same stop and time.
    const route = await changeTransportCatalog(desk, { operation: "create-route", code: `S${tag}`, title: "Fictional route 5", direction: "inbound" });
    await changeTransportCatalog(desk, { operation: "publish-stops", route, expected: 0, stops: [{ label: "Depot", offset: 0, lat: 12.29, lon: 76.59 }, { label: "Cedar Gate", offset: 5, lat: 12.3, lon: 76.6 }, { label: "College", offset: 25, lat: 12.31, lon: 76.61 }] });
    const { rows: [picked] } = await q("SELECT stop_id FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 AND label='Cedar Gate'", [i, route]);
    await changeTransportCatalog(who("asha"), { operation: "student-choice", route, stop: picked.stop_id });
    assert.equal((await line())!.value, "No time set yet");
    const vehicle = await changeTransportCatalog(desk, { operation: "create-vehicle", title: "Bus 5", seats: 30, capacity: 35 }), leaves = new Date(Date.now() + 3 * 86_400_000);
    const weekday = new Date(`${new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short" }).format(leaves)}T00:00:00Z`).getUTCDay() || 7;
    await changeTransportCatalog(desk, { operation: "create-schedule", route, vehicle, weekday, departure: "07:20" });
    const route5 = (await line())!, facts = (await studentFacts(who("asha"), tz)).find(x => x.key === "bus")!;
    assert.match(route5.what, /^Bus \w+day from Cedar Gate$/);
    assert.equal(route5.value, "7:25 AM");
    assert.deepEqual([facts.value, facts.detail], ["Cedar Gate, 7:25 AM", "Fictional route 5, planned time"]);
    // The office retires the only weekly service. A trip that is already made still runs and is still said; cancelled with it, no bus is promised,
    // also not from the time on the college's list.
    const { rows: [weekly] } = await q("SELECT id FROM transport_schedule WHERE institution_id=$1 AND route_id=$2 AND active", [i, route]), at = `${new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short" }).format(leaves)} 07:20+05:30`;
    await q(`INSERT INTO transport_trip (institution_id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,state,created_by)
      VALUES ($1,$2,$3,1,$4,$5::date,$6,'live','scheduled',$7)`, [i, weekly.id, route, vehicle, at.slice(0, 10), at, desk.account]);
    await retireService(desk, { schedule: weekly.id, trips: "keep" });
    assert.equal((await line())!.value, route5.value, "the trip already made");
    await q("UPDATE transport_trip SET state='cancelled',ended_at=now() WHERE institution_id=$1 AND schedule_id=$2", [i, weekly.id]);
    assert.equal((await line())!.value, "No time set yet");
    await q("INSERT INTO transport_bus (institution_id,id,code,area,route_id) VALUES ($1,$2,'F2','Fictional area',$3)", [i, second, route]);
    await q("INSERT INTO transport_bus_stop (institution_id,id,bus_id,stop_order,label,pickup_time) VALUES ($1,$2,$2,1,'Fern Square','07:30')", [i, second]);
    await q("INSERT INTO transport_bus_rider (institution_id,bus_id,stop_id,name,kind,account_id,source) VALUES ($1,$2,$2,'Fictional asha','student',$3,'self')", [i, second, who("asha").account]);
    assert.deepEqual(await line(), { key: "bus", what: "Bus from Fern Square", value: "No time set yet", href: listed.href });
    await q("UPDATE transport_trip SET state='scheduled',ended_at=NULL WHERE institution_id=$1 AND schedule_id=$2", [i, weekly.id]);
    assert.equal((await line())!.value, "7:30 AM");
    assert.equal(await riderStop(who("left")), null, "a student who left");
    assert.equal(await riderStop(who("asha", "student", elsewhere)), null, "another college");
  } finally {
    for (const table of ["transport_choice", "transport_bus_rider", "transport_bus_stop", "transport_bus", "calendar_entry", "transport_trip"]) await q(`DELETE FROM ${table} WHERE institution_id=$1`, [i]);
  }
});

test("a teacher's line of the day has their own classes and those they cover, and nobody else's", async () => {
  await during(async () => { await lesson(id.signals, until("12:00"), until("12:30")); await lesson(id.maths, until("13:00"), until("13:30"), "cancelled", "Fictional"); }, async () => {
    const line = (await teacherHome(who("riya"), tz))!.day;
    assert.ok(line === null || line!.blocks.every(p => p.course === "Fictional Signals" && p.section === "EEE A"));
    assert.deepEqual((await teacherDays(who("riya"), new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short" }).format(new Date()))).map(c => c.course), ["Fictional Signals"]);
    assert.deepEqual(await teacherDays(who("dev", "faculty"), "2027-01-01"), []);
    assert.deepEqual(await teacherDays(who("asha"), "2027-01-01"), []);
  }, noClasses);
});
