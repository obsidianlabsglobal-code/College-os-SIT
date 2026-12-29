// covers: AI-013, SL-011, SL-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { changeClass } from "../lib/academic-day";
import { createAssignment, publishAssignment, submitAssignment } from "../lib/assignments";
import { roleKinds, runJobs } from "../lib/automation";
import { closeHostedWorkerPool } from "../lib/cron-worker";
import { db, routeDatabase } from "../lib/db";
import { preferences, saveSubscriptions } from "../lib/preferences";
import { deliverPush, savePushSubscription, takeAllPushMessages } from "../lib/push";
import { quickSteps, runQuickPass } from "../lib/quick-alerts";
import { setQueuedWork, startQuickAlerts } from "../lib/queued-work";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { clearSeatingFixture, seatingFixture, type SeatingFixture } from "./exam-seating-fixture";

// A class that was cancelled, moved or given another room, and work due soon, on the phones of students who switched phone alerts on. The real
// queue, the real nexus_app and nexus_worker roles; the phone service is a stub and nothing leaves this machine.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), i = f.institution;
const rows = async <T extends object>(sql: string, params: unknown[] = []) => (await owner.query<T>(sql, params)).rows;
let x: SeatingFixture, office: Scope, timezone = "", env: Record<string, string> = {};
const student = (n: number, cls = 0): Scope => ({ institution: i, account: x.students[cls][n], role: "student" });
const teacher = (n: number): Scope => ({ institution: i, account: x.teachers[n], role: "faculty" });
const calls: { url: string; at: number }[] = [];
let answer: (url: string) => number = () => 201, wait = 0;
const stub = { fetch: async (url: string) => { calls.push({ url, at: Date.now() }); if (wait) await new Promise(done => setTimeout(done, wait)); return { status: answer(url) }; } };
const pass = () => runQuickPass({ steps: quickSteps({ env, ...stub }) });
const phoneOf = (scope: Scope) => `https://fcm.googleapis.com/fcm/send/${scope.account}`;
type Phone = { title: string; body: string; url: string; kind: string; phone_state: string; error_category: string | null };
const phones = (about: string, scope = student(0)) => rows<Phone>(`SELECT title,body,url,kind,phone_state,error_category FROM push_message WHERE account_id=$1 AND coalesce(session_id,assignment_id)=$2 ORDER BY created_at`, [scope.account, about]);
const states = async (about: string, scope = student(0)) => (await phones(about, scope)).map(p => p.phone_state);

/** Sets the college's clock to this hour (its minutes are the server's), without touching the server's. */
async function clockTo(hour: number) {
  const o = ((hour - new Date().getUTCHours()) % 24 + 24) % 24, e = o > 12 ? o - 24 : o;
  await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, e === 0 ? "UTC" : `Etc/GMT${e > 0 ? "-" : "+"}${Math.abs(e)}`]);
}
/** A published class at this college time, `days` from the college's today. */
async function lesson(days: number, time: string, { cls = 0, room = 0, minutes = 50 } = {}) {
  const id = randomUUID();
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,$2,$3,$4,$5,$6,tstzrange(t.at,t.at+make_interval(mins=>$9),'[)'),'published',$5,now() FROM institution i
    CROSS JOIN LATERAL (SELECT ((clock_timestamp() AT TIME ZONE i.timezone)::date+$7::int+$8::time) AT TIME ZONE i.timezone AS at) t WHERE i.id=$1`,
  [i, id, x.offerings[cls], x.sections[cls], x.teachers[cls], x.rooms[room], days, time, minutes]);
  return id;
}
/** A published class this many minutes from now. */
async function lessonIn(minutes: number, options: { cls?: number; room?: number } = {}) {
  const id = await lesson(3, "11:00", options);
  await owner.query("UPDATE class_session SET slot=tstzrange(now()+make_interval(mins=>$2),now()+make_interval(mins=>$2+50),'[)') WHERE id=$1", [id, minutes]);
  return id;
}
const cancel = (session: string, revision = 0) => changeClass(office, { operation: "cancel", session, revision, reason: "Teacher is unwell" });

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  timezone = (await rows<{ timezone: string }>("SELECT timezone FROM institution WHERE id=$1", [i]))[0].timezone;
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  env = { NEXUS_PUSH_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url"),
    NEXUS_PUSH_PRIVATE_KEY: jwk.d!, NEXUS_PUSH_SUBJECT: "mailto:pilot@nexus.example.invalid" };
  Object.assign(process.env, env);
  x = await seatingFixture(owner, 30);
  office = { institution: i, role: "admin", account: (await rows<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]))[0].id };
  for (const n of [0, 1]) await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, x.offerings[n], x.teachers[n]]);
});
beforeEach(async () => {
  await owner.query("UPDATE job SET status='cancelled',finished_at=now() WHERE status IN ('queued','running')");
  await owner.query("UPDATE push_message SET phone_state='skipped',next_attempt_at=NULL WHERE phone_state IN ('waiting','failed')");
  await owner.query("UPDATE quick_alert_pass SET enabled=true,since=NULL,lease_token=NULL,lease_until=NULL,last_run_at=NULL");
  await owner.query("DELETE FROM channel_setting WHERE institution_id=$1", [i]);
  await owner.query("DELETE FROM push_subscription WHERE account_id=ANY($1)", [x.students.flat()]);
  await owner.query("UPDATE class_session SET state='cancelled' WHERE offering_id=ANY($1) AND state='published'", [x.offerings]);
  await clockTo(12);
  await savePushSubscription(student(0), { endpoint: phoneOf(student(0)) });
  answer = () => 201; wait = 0; calls.length = 0;
});
after(async () => {
  setQueuedWork(undefined);
  try {
    await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, timezone]);
    await owner.query("DELETE FROM push_message WHERE account_id=ANY($1)", [x.students.flat()]);
    await owner.query("DELETE FROM push_subscription WHERE account_id=ANY($1)", [x.students.flat()]);
    await owner.query("DELETE FROM semester_move WHERE institution_id=$1 AND section_id=ANY($2)", [i, x.sections]);
    await clearSeatingFixture(owner, x).catch(() => undefined);  // people who handed work in keep their history
  } finally { await Promise.all([owner.end(), db.end(), closeHostedWorkerPool()]); }
});

test("a cancelled class, a new time and a new room each ring once, name only the subject, time and room, and open that class", async () => {
  const gone = await lesson(1, "11:00"), later = await lesson(2, "11:00"), room = await lesson(3, "11:00");
  await cancel(gone); await pass();
  const [first] = await phones(gone);
  assert.deepEqual([first.title, first.kind, first.phone_state, calls.map(c => c.url)], ["Class cancelled", "class", "sent", [phoneOf(student(0))]]);
  assert.match(first.body, /^Fictional course \w+ 1, \w{3} \d{1,2} \w{3}, 11:00 am, Seating hall \w+ 1$/);
  assert.equal(first.url, `/timetable?institution=${i}&role=student&session=${gone}#class-details`);
  assert.doesNotMatch(first.body + first.title, /teacher|student|unwell/i);

  const wall = (await rows<{ d: string }>("SELECT to_char(lower(slot) AT TIME ZONE $2,'YYYY-MM-DD') AS d FROM class_session WHERE id=$1", [later, (await rows<{ timezone: string }>("SELECT timezone FROM institution WHERE id=$1", [i]))[0].timezone]))[0].d;
  await changeClass(office, { operation: "move", session: later, revision: 0, reason: "Clash", start: `${wall}T15:00`, end: `${wall}T15:50` });
  // A new room, written the way the room change does it.
  await owner.query(`WITH c AS (INSERT INTO class_room_change (institution_id,session_id,revision,from_room_id,to_room_id,from_room_name,to_room_name,reason,actor_id)
    SELECT $1,$2,1,$3,$4,'A','B','Projector',$5) UPDATE class_session SET room_id=$4,change_reason='Projector',revision=1 WHERE id=$2`, [i, room, x.rooms[0], x.rooms[1], office.account]);
  await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,revision) VALUES ($1,$2,$3,'class.room_changed',1)", [i, office.account, room]);
  await pass(); await pass();
  assert.deepEqual((await phones(later)).map(p => [p.title, p.phone_state, /3:00 pm/.test(p.body)]), [["Class moved to a new time", "sent", true]]);
  assert.deepEqual((await phones(room)).map(p => [p.title, p.phone_state, p.body.endsWith("2")]), [["Class in a new room", "sent", true]]);
  // The phone gets the words once, and only the person they are for.
  assert.deepEqual((await takeAllPushMessages(student(0).account)).map(m => m.title).sort(), ["Class cancelled", "Class in a new room", "Class moved to a new time"]);
  assert.deepEqual([await takeAllPushMessages(student(0).account), await takeAllPushMessages(student(1).account)], [[], []]);
  assert.deepEqual(await states(gone, student(1)), [], "a student who never switched phone alerts on");
  assert.deepEqual(await states(gone, student(0, 1)), [], "another class");
});

test("no ring for a class that has started, changed again or left the student's timetable, and one ring when a subject is taken off for the term", async () => {
  const started = await lessonIn(30), twice = await lesson(1, "11:00"), left = await lesson(1, "14:00", { cls: 0 });
  await cancel(started);
  await owner.query("UPDATE class_session SET slot=tstzrange(now()-interval '1 minute',now()+interval '49 minutes','[)') WHERE id=$1", [started]);
  await pass();
  assert.deepEqual([await states(started), calls.length], [[], 0], "the class had started before the alert was written");
  // Queued in time, and the class started before the phone could be reached.
  await owner.query("UPDATE class_session SET slot=tstzrange(now()+interval '5 minutes',now()+interval '55 minutes','[)'),state='published',revision=0 WHERE id=$1", [started]);
  await cancel(started);
  await routeDatabase(owner, () => runJobs({ quick: true }));
  assert.deepEqual(await states(started), ["waiting"]);
  await owner.query("UPDATE class_session SET slot=tstzrange(now()-interval '1 minute',now()+interval '49 minutes','[)') WHERE id=$1", [started]);
  await deliverPush({ env, ...stub });
  assert.deepEqual([(await phones(started)).map(p => [p.phone_state, p.error_category]), calls.length], [[["skipped", "expired"]], 0]);
  assert.deepEqual((await takeAllPushMessages(student(0).account)).filter(m => m.url.includes(started)), [], "and another alert does not take it along");

  // Moved, then cancelled before the first alert was sent: only the cancellation rings.
  await owner.query("UPDATE class_session SET revision=1 WHERE id=$1", [twice]);
  await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,revision) VALUES ($1,$2,$3,'class.moved',1)", [i, office.account, twice]);
  await routeDatabase(owner, () => runJobs({ quick: true }));
  await cancel(twice, 1); await pass();
  assert.deepEqual((await phones(twice)).map(p => [p.title, p.phone_state]), [["Class moved to a new time", "skipped"], ["Class cancelled", "sent"]]);
  await cancel(left); await routeDatabase(owner, () => runJobs({ quick: true }));
  await owner.query("UPDATE roster SET ended_at=now() WHERE offering_id=$1 AND account_id=$2", [x.offerings[0], student(0).account]);
  try { calls.length = 0; await deliverPush({ env, ...stub }); assert.deepEqual([await states(left), calls.length], [["skipped"], 0]); }
  finally { await owner.query("UPDATE roster SET ended_at=NULL WHERE offering_id=$1 AND account_id=$2", [x.offerings[0], student(0).account]); }

  // Fourteen weeks of one class cancelled together.
  const weeks: string[] = [];
  for (let week = 0; week < 14; week++) { weeks.push(await lesson(2 + 7 * week, "09:00", { room: 2 })); await cancel(weeks[week]); }
  calls.length = 0;
  while (await pass()) { /* until nothing recent is left */ }
  const told = await Promise.all(weeks.map(id => states(id)));
  assert.deepEqual([told.flat(), calls.length], [["sent"], 1]);
});

test("quiet from 21:00 to 07:00, except a change to a class before 10:00 the next morning: until 22:00 and from 06:00", async () => {
  const at = async (hour: number, days: number, time: string) => {
    await clockTo(hour); calls.length = 0;
    const id = await lesson(days, time, { minutes: 20 });
    await cancel(id); await pass();
    const [state] = await states(id);
    await owner.query("UPDATE push_message SET phone_state='skipped',next_attempt_at=NULL WHERE session_id=$1 AND phone_state='waiting'", [id]);
    return `${state} ${calls.length}`;
  };
  assert.equal(await at(20, 1, "11:00"), "sent 1");
  assert.equal(await at(21, 1, "09:00"), "sent 1", "9 tomorrow, at 21:xx");
  assert.equal(await at(21, 1, "10:00"), "waiting 0", "10 tomorrow is not before 10");
  assert.equal(await at(21, 2, "09:00"), "waiting 0", "the day after tomorrow can wait");
  assert.equal(await at(22, 1, "09:00"), "waiting 0");
  assert.equal(await at(3, 0, "09:00"), "waiting 0");
  assert.equal(await at(6, 0, "09:30"), "sent 1", "this morning, from 06:00");
  assert.equal(await at(6, 0, "11:00"), "waiting 0");
  assert.equal(await at(6, 1, "09:00"), "waiting 0", "tomorrow's class waits until 07:00");
  assert.equal(await at(7, 0, "11:00"), "sent 1");

  // Moved at 21:xx from tomorrow 08:00 to three days on: the student would set out for the old time.
  for (const [from, state] of [["08:00", "sent 1"], ["11:00", "waiting 0"]] as const) {
    await clockTo(21); calls.length = 0;
    const id = await lesson(1, from), on = (await rows<{ d: string }>("SELECT to_char((clock_timestamp() AT TIME ZONE timezone)::date+4,'YYYY-MM-DD') AS d FROM institution WHERE id=$1", [i]))[0].d;
    await changeClass(office, { operation: "move", session: id, revision: 0, reason: "Fictional reason", start: `${on}T11:00`, end: `${on}T11:50` }); await pass();
    assert.equal(`${(await states(id))[0]} ${calls.length}`, state, `moved away from ${from}`);
    await owner.query("UPDATE push_message SET phone_state='skipped',next_attempt_at=NULL WHERE session_id=$1", [id]);
    await owner.query("UPDATE class_session SET state='cancelled' WHERE id=$1", [id]);
  }

  // Held at 23:xx, it rings at 06:xx; a bus alert in between does not take it along.
  await clockTo(23);
  const held = await lesson(1, "08:30"); await cancel(held); await pass();
  await owner.query("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,'Bus late','','/transport','bus')", [i, student(0).account]);
  assert.deepEqual((await takeAllPushMessages(student(0).account)).map(m => m.title), ["Bus late"]);
  calls.length = 0;
  // Seven hours later on the college's clock, the class is this morning.
  await owner.query("UPDATE push_message SET created_at=created_at-interval '7 hours',next_attempt_at=next_attempt_at-interval '7 hours' WHERE session_id=$1", [held]);
  await owner.query("UPDATE class_session SET slot=tstzrange(lower(slot)-interval '7 hours',upper(slot)-interval '7 hours','[)') WHERE id=$1", [held]);
  await owner.query("UPDATE quick_alert_pass SET since=since-interval '7 hours'");
  await clockTo(6); await pass();
  assert.deepEqual([await states(held), calls.length], [["sent"], 1]);
});

test("work due within a day rings once, not at night, and not after it was handed in", async () => {
  const make = async (title: string, hours: number) => {
    const zone = (await rows<{ timezone: string }>("SELECT timezone FROM institution WHERE id=$1", [i]))[0].timezone;
    const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: zone }).format(Date.now() + hours * 3_600_000).replace(" ", "T");
    const id = await createAssignment(teacher(0), { offering: x.offerings[0], title, description: "Fictional.", deadline, marks: 10, file: null });
    await publishAssignment(teacher(0), id);
    return id;
  };
  await savePushSubscription(student(1), { endpoint: phoneOf(student(1)) });
  const soon = await make("Secret title", 20), far = await make("Far", 72);
  await pass();
  const [note] = await phones(soon);
  assert.deepEqual([note.title, note.kind, note.phone_state, note.url], ["Work due soon", "reminder", "sent", `/assignments/${soon}?institution=${i}&role=student`]);
  assert.match(note.body, /^Fictional course \w+ 1, due \w{3} \d{1,2} \w{3}, \d{1,2}:\d\d [ap]m$/);
  assert.deepEqual([await states(far), (await states(soon, student(1))).length], [[], 1]);
  await pass(); assert.equal((await phones(soon)).length, 1);

  await clockTo(22); calls.length = 0;
  const night = await make("Night", 20); await pass();
  assert.deepEqual([await states(night), await states(night, student(1)), calls.length], [["waiting"], ["waiting"], 0]);
  await submitAssignment(student(1), night, randomUUID(), "Done early", null);
  await clockTo(8); await pass();
  assert.deepEqual([await states(night), await states(night, student(1)), calls.map(c => c.url)], [["sent"], ["skipped"], [phoneOf(student(0))]]);
});

test("each kind has its own switch, on for whoever switched phone alerts on, and it is the student's alone", async () => {
  const me = student(0), save = (phone: string[]) => saveSubscriptions(me, roleKinds.student, { in_app: roleKinds.student, phone: [...phone, "notice"] });
  assert.deepEqual((await preferences(me)).muted_push_kinds, []);
  await save(["bus", "reminder", "fee", "library_hold", "loan_due"]);
  const off = await lesson(1, "11:00"); await cancel(off); await pass();
  assert.deepEqual([await states(off), calls.length], [["muted"], 0]);
  assert.equal(await rows("SELECT 1 FROM notification WHERE recipient_id=$1 AND entity_id=$2", [me.account, off]).then(r => r.length), 1, "still in the app");
  await save(["bus", "class", "fee", "library_hold", "loan_due"]);
  const on = await lesson(1, "12:00"); await cancel(on); await pass();
  assert.deepEqual([await states(on), (await preferences(me)).muted_push_kinds], [["sent"], ["reminder"]]);
  await assert.rejects(async () => saveSubscriptions(teacher(0), roleKinds.faculty, { in_app: [], phone: ["class"] }), /not sent to your role/);
  await save(["bus", "class", "reminder", "fee", "library_hold", "loan_due"]);
});

test("100 class changes in a busy stretch: at least 95 in 100 phone alerts leave within 5 minutes", { timeout: 240_000 }, async t => {
  const both = [0, 1].flatMap(cls => x.students[cls].map((_, n) => student(n, cls)));
  for (const s of both) await savePushSubscription(s, { endpoint: phoneOf(s) });
  // 100 classes over the next days, 50 for each of two classes of 30 students: 3,000 phone alerts.
  const lessons = await Promise.all(Array.from({ length: 100 }, (_, n) => lesson(1 + Math.floor(n / 20), `${String(8 + Math.floor((n % 20) / 2)).padStart(2, "0")}:00`, { cls: n % 2, room: n % 2, minutes: 50 })));
  // One web server as in production: `after` runs its callback once the answer is out. The phone service takes 40 ms and one phone in 20 refuses at first.
  const requests = new AsyncLocalStorage<(() => Promise<void>)[]>(), background: Promise<unknown>[] = [];
  let ahead = 0;
  startQuickAlerts(callback => { const store = requests.getStore(); if (!store) throw new Error("outside a request"); store.push(callback); },
    pool => runQuickPass({ pool, steps: quickSteps({ env, ...stub }) }), () => Date.now() + ahead);
  const request = async <T>(handler: () => Promise<T>) => {
    const store: (() => Promise<void>)[] = [], value = await requests.run(store, handler);
    background.push(requests.run(store, async () => { for (let n = 0; n < store.length; n++) await store[n](); }));
    return value;
  };
  wait = 40;
  const refused = new Set(both.filter((_, n) => n % 20 === 0).map(phoneOf)), once = new Set<string>();
  answer = url => { if (refused.has(url) && !once.has(url)) { once.add(url); return 503; } return 201; };
  const changedAt = new Map<string, number>(), gap = () => new Promise(done => setTimeout(done, Math.random() * 120));
  // Half of them one after the other between other people's pages, half at the same moment (the start of a strike day).
  for (const id of lessons.slice(0, 50)) { await request(() => cancel(id)); changedAt.set(id, Date.now()); await request(() => db.query("SELECT 1")); await gap(); }
  await Promise.all(lessons.slice(50).map(async id => { await request(() => cancel(id)); changedAt.set(id, Date.now()); }));
  const left = async () => (await rows<{ n: number }>("SELECT count(*)::int AS n FROM push_message WHERE session_id=ANY($1) AND phone_state IN ('waiting','failed') AND next_attempt_at IS NOT NULL", [lessons]))[0].n
    + (await rows<{ n: number }>("SELECT count(*)::int AS n FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=ANY($1) AND j.status IN ('queued','running')", [lessons]))[0].n;
  // Other people keep opening pages. A second try waits 30 s; the clock is moved on by that much and the delay is counted.
  const skipped = new Map<string, number>();
  for (let round = 0; round < 60 && await left(); round++) {
    await Promise.all(background.splice(0));
    const later = await rows<{ id: string }>("UPDATE push_message SET next_attempt_at=clock_timestamp() WHERE session_id=ANY($1) AND phone_state='failed' AND next_attempt_at>clock_timestamp() RETURNING id", [lessons]);
    if (later.length) { ahead += 31_000; for (const { id } of later) skipped.set(id, (skipped.get(id) ?? 0) + 31_000); }
    ahead += 20_000;  // the server looks again at the next request after 20 s
    for (const { id } of await rows<{ id: string }>("SELECT id FROM push_message WHERE session_id=ANY($1) AND phone_state IN ('waiting','failed') AND next_attempt_at IS NOT NULL", [lessons])) skipped.set(id, (skipped.get(id) ?? 0) + 20_000);
    await request(() => db.query("SELECT 1"));
    await Promise.all(background.splice(0));
  }
  const sent = await rows<{ id: string; session_id: string; at: Date; phone_state: string }>("SELECT id,session_id,phone_attempted_at AS at,phone_state FROM push_message WHERE session_id=ANY($1)", [lessons]);
  assert.equal(sent.length, 3_000, "every student of the class, once for each change");
  const delays = sent.map(s => s.phone_state === "sent" ? Math.max(0, s.at.getTime() - changedAt.get(s.session_id)!) + (skipped.get(s.id) ?? 0) : Infinity).sort((a, b) => a - b);
  const share = delays.filter(ms => ms <= 300_000).length / delays.length, at = (p: number) => Math.round(delays[Math.ceil(delays.length * p) - 1] / 100) / 10;
  t.diagnostic(`measured: ${sent.length} phone alerts of 100 changes; half within ${at(.5)} s, 95% within ${at(.95)} s, slowest ${at(1)} s; ${Math.round(share * 1000) / 10}% within 5 minutes`);
  assert.ok(share >= 0.95, `${share}`);
});

test("a subject of an earlier semester gives no shortage alert and is not in the mentor's digest", async () => {
  const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL }), mentor = teacher(2);
  try {
    for (const cls of [0, 1]) {
      const held = await lesson(-1, "10:00", { cls, room: cls });
      await owner.query("UPDATE class_session SET state='conducted' WHERE id=$1", [held]);
      await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, held, x.teachers[cls]]);
      await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,'absent')", [i, held, x.students[cls][5]]);
      await owner.query("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4)", [i, x.sections[cls], mentor.account, office.account]);
    }
    const term = randomUUID();
    await owner.query("INSERT INTO academic_term (institution_id,id,scheme_id,name) SELECT $1,$2,scheme_id,$3 FROM academic_term WHERE institution_id=$1 AND id=$4", [i, term, `Next ${x.tag}`, f.term]);
    await owner.query(`INSERT INTO semester_move (institution_id,section_id,from_term_id,to_term_id,last_day,first_day,moved_by) VALUES ($1,$2,$3,$4,current_date-20,current_date-10,$5)`, [i, x.sections[0], f.term, term, office.account]);
    await owner.query("DELETE FROM attendance_mentor_digest WHERE institution_id=$1", [i]);
    await clockTo(18);
    await worker.query("SELECT public.attendance_shortage_scan()");
    const told = async (kind: string, account: string) => rows<{ title: string }>("SELECT title FROM notification WHERE kind=$1 AND recipient_id=$2", [kind, account]);
    assert.deepEqual([(await told("attendance_shortage", x.students[0][5])).length, (await told("attendance_shortage", x.students[1][5])).length], [0, 1]);
    assert.deepEqual((await told("attendance_digest", mentor.account)).map(n => n.title), ["Attendance today: 1 of your mentees is below the minimum in 1 subject."]);
    // The same count when the digest is caught up in the night.
    await owner.query("DELETE FROM attendance_mentor_digest WHERE institution_id=$1", [i]);
    await owner.query("UPDATE worker_schedule SET last_outcome='failed' WHERE key='attendance-shortage'");
    await clockTo(3);
    await owner.query("SELECT public.attendance_digest_catch_up()");
    assert.match((await told("attendance_digest", mentor.account)).map(n => n.title).join("|"), /Attendance up to [^|]*1 of your mentees is below the minimum in 1 subject\./);
  } finally { await worker.end(); }
});
