// covers: AI-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { closeHostedWorkerPool, hostedWorkerPass, hostedWorkerSteps } from "../lib/cron-worker";
import { db } from "../lib/db";
import { automationOverview, notifications } from "../lib/automation";
import { scheduleHandlers, runSchedules } from "../lib/schedules";
import { drainBatches, runWorkerPass } from "../lib/worker-pass";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// Vercel Hobby runs one worker pass a day, at some minute of the hour from 21:30 UTC (03:00 in India). These tests run the real
// hosted pass as nexus_worker once per simulated night and check that every promise is kept once, late at worst, never lost.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = f.institution, tag = randomUUID().slice(0, 8), marker = `nightly-${tag}`;
const book = randomUUID(), loan = randomUUID(), notice = randomUUID(), room = randomUUID(), course = randomUUID(), offering = randomUUID(), session = randomUUID();
let addedMentor = false, timezone = "", schedules: Record<string, unknown>[] = [];
const account = (alias: string) => as.get(alias)!.account;
const count = async (sql: string, params: unknown[] = []) => Number((await owner.query(sql, params)).rows[0].count);

/** Sets the college's clock to 03:xx without touching the server's: the pass then sees the hour the real host gives it. */
async function clockTo(hour: number) {
  const o = ((hour - new Date().getUTCHours()) % 24 + 24) % 24, e = o > 12 ? o - 24 : o;
  await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, e === 0 ? "UTC" : `Etc/GMT${e > 0 ? "-" : "+"}${Math.abs(e)}`]);
}
/** One day passes: everything the scans compare with today moves a day (less a few minutes, as the host's start time does) back. */
async function nextNight(minutesEarlier = 0) {
  await owner.query("UPDATE worker_schedule SET next_run_at=next_run_at-$1::interval,last_started_at=last_started_at-$1::interval,last_finished_at=last_finished_at-$1::interval",
    [`${24 * 60 - minutesEarlier} minutes`]);
  await owner.query("UPDATE custody_loan SET due_on=due_on-1 WHERE id=$1", [loan]);
  await owner.query("UPDATE loan_reminder SET due_on=due_on-1 WHERE loan_id=$1", [loan]);
  await owner.query("UPDATE attendance_mentor_digest SET day=day-1 WHERE institution_id=$1", [i]);
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL])
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
  timezone = (await owner.query("SELECT timezone FROM institution WHERE id=$1", [i])).rows[0].timezone;
  schedules = (await owner.query("SELECT * FROM worker_schedule")).rows;
  await owner.query("DELETE FROM attendance_mentor_digest WHERE institution_id=$1", [i]);
  // A mentor whose only mentee missed the only class of a subject, and nothing recorded by any other test.
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, room, `Room ${marker}`]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, course, f.department, `Course ${marker}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, course, f.section, f.term]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'faculty')", [i, offering, account("student"), account("faculty")]);
  addedMentor = (await owner.query("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [i, f.section, account("faculty"), account("admin")])).rowCount === 1;
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()-interval '9 days',now()-interval '9 days'+interval '7 minutes','[)'),'conducted',$7,now())`,
  [i, session, offering, f.section, account("faculty"), room, account("admin")]);
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, session, account("faculty")]);
  await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,'absent')", [i, session, account("student")]);
  await owner.query("INSERT INTO library_item (institution_id,id,title,author,copies,created_by) VALUES ($1,$2,$3,'Fictional Author',1,$4)", [i, book, `Book ${marker}`, account("admin")]);
});
after(async () => {
  try {
    await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [i, timezone]);
    for (const row of schedules) await owner.query("UPDATE worker_schedule SET next_run_at=$2,last_started_at=$3,last_finished_at=$4,last_outcome=$5,last_count=$6 WHERE key=$1",
      [row.key, row.next_run_at, row.last_started_at, row.last_finished_at, row.last_outcome, row.last_count]);
    await owner.query("DELETE FROM worker_schedule WHERE key LIKE 'test-%'");
    await owner.query("DELETE FROM worker_heartbeat WHERE worker='hosted-cron'");
    await owner.query("DELETE FROM attendance_mentor_digest WHERE institution_id=$1", [i]);
    await owner.query("DELETE FROM attendance_shortage_state WHERE offering_id=$1", [offering]);
    // Deleting the events also deletes the notifications that point at them.
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE ref=$1)", [marker]);
    await owner.query("DELETE FROM notification WHERE entity_id=ANY($1) OR (kind='attendance_digest' AND entity_id=$2)", [[notice, loan, offering], i]);
    await owner.query("DELETE FROM audit_event WHERE ref=$1", [marker]).catch(() => undefined);
    await owner.query("DELETE FROM notice WHERE id=$1", [notice]);
    await owner.query("DELETE FROM custody_loan WHERE book_id=$1", [book]);
    await owner.query("DELETE FROM library_item WHERE id=$1", [book]);
    await owner.query("DELETE FROM class_attendance_mark WHERE session_id=$1", [session]);
    await owner.query("DELETE FROM class_attendance_revision WHERE session_id=$1", [session]);
    await owner.query("DELETE FROM class_session WHERE id=$1", [session]);
    await owner.query("DELETE FROM roster WHERE offering_id=$1", [offering]);
    if (addedMentor) await owner.query("DELETE FROM section_mentor WHERE institution_id=$1 AND section_id=$2 AND account_id=$3", [i, f.section, account("faculty")]);
    await owner.query("DELETE FROM offering WHERE id=$1", [offering]);
    await owner.query("DELETE FROM course WHERE id=$1", [course]);
    await owner.query("DELETE FROM campus_resource WHERE id=$1", [room]);
  } finally {
    await Promise.all([owner.end(), db.end(), closeHostedWorkerPool()]);
  }
});

test("one pass a night at 03:00: every schedule runs every night, reminders keep their stages and the mentor digest is sent, once a day", async () => {
  await clockTo(3);
  await owner.query("UPDATE worker_schedule SET next_run_at=clock_timestamp()-interval '1 minute',last_finished_at=clock_timestamp()-interval '1 day',last_outcome='succeeded'");
  await owner.query(`INSERT INTO custody_loan (institution_id,id,book_id,borrower_id,due_on,issued_by)
    SELECT $1,$2,$3,$4,(clock_timestamp() AT TIME ZONE i.timezone)::date+3,$5 FROM institution i WHERE i.id=$1`, [i, loan, book, account("student"), account("admin")]);
  const keys = (await owner.query<{ key: string }>("SELECT key FROM worker_schedule ORDER BY key")).rows.map(r => r.key);
  assert.deepEqual(keys, Object.keys(scheduleHandlers).sort(), "every scheduled key has a handler and every handler a schedule");
  const reminders = () => count("SELECT count(*) FROM notification WHERE kind='loan_due' AND entity_id=$1", [loan]);
  const digests = () => count("SELECT count(*) FROM notification WHERE kind='attendance_digest' AND recipient_id=$1", [account("faculty")]);
  const firstDigests = await digests();
  const seen: number[] = [];
  // Twelve nights: due in 3 days on the first, 8 days overdue on the last. Each night starts 9 minutes earlier than the one
  // before, which would skip a day if any schedule waited a full 24 hours. Every pass is sent twice, as a retried call would be.
  for (let night = 0; night < 12; night++) {
    if (night) await nextNight(9);
    const pass = await hostedWorkerPass(40_000);
    assert.equal(pass.complete, true, JSON.stringify(pass.steps));
    const ran = (pass.steps.schedules as { result: Record<string, unknown> }).result;
    assert.deepEqual(Object.keys(ran).sort(), keys, `night ${night}: nothing was skipped`);
    assert.ok(Object.values(ran).every(n => typeof n === "number"), JSON.stringify(ran));
    const again = await hostedWorkerPass(40_000);
    assert.deepEqual((again.steps.schedules as { result: object }).result, {}, "a second call the same night runs nothing again");
    seen.push(await reminders());
    assert.equal(await digests() - firstDigests, night + 1, `night ${night}: one digest for the day before`);
  }
  assert.deepEqual(seen, [0, 1, 1, 2, 3, 3, 3, 3, 3, 3, 3, 4], "2 days before, on the day, the day after, then a week later");
  assert.match((await owner.query("SELECT title FROM notification WHERE kind='attendance_digest' AND recipient_id=$1 ORDER BY event_id DESC LIMIT 1", [account("faculty")])).rows[0].title,
    /^Attendance up to \d\d \w{3}: \d+ of your mentees? (is|are) below the minimum in \d+ subjects?\.$/);
  assert.ok((await notifications(as.get("faculty")!)).some(n => n.kind === "attendance_digest"));
  // The Automation Centre says the truth about this host once no worker has been seen in the last half minute.
  await owner.query("UPDATE worker_heartbeat SET seen_at=seen_at-interval '10 minutes'");
  const overview = (await automationOverview(as.get("admin")!))!;
  assert.deepEqual([overview.workerLive, overview.workerOnTimer], [false, true]);
});

test("the digest catch-up stays quiet when a run already covered yesterday evening, and never doubles the 17:00 digest", async () => {
  const digests = () => count("SELECT count(*) FROM attendance_mentor_digest WHERE institution_id=$1", [i]);
  const catchUp = async () => (await owner.query<{ sent: number }>("SELECT public.attendance_digest_catch_up() AS sent")).rows[0].sent;
  await owner.query("DELETE FROM attendance_mentor_digest WHERE institution_id=$1", [i]);
  await owner.query("UPDATE worker_schedule SET last_finished_at=clock_timestamp()-interval '1 hour',last_outcome='succeeded' WHERE key='attendance-shortage'");
  await clockTo(3);
  await catchUp();
  assert.equal(await digests(), 0, "a worker that runs every hour sent it at 17:00 or had nothing to send");
  await owner.query("UPDATE worker_schedule SET last_outcome='failed' WHERE key='attendance-shortage'");
  await catchUp(); await catchUp();
  assert.equal(await digests(), 1, "a failed evening run is made up for once");
  await clockTo(18);
  await catchUp();
  assert.equal(await digests(), 1, "from 17:00 the ordinary scan sends today's");
});

test("a backlog of 160 jobs and more drains in one pass, within its budget, and nothing is sent twice", async () => {
  await clockTo(3);
  await owner.query(`INSERT INTO notice (institution_id,id,author_id,author_role,title,body,published_at) VALUES ($1,$2,$3,'principal',$4,'Fictional',now())`, [i, notice, account("principal"), `Notice ${marker}`]);
  await owner.query(`INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) SELECT $1,$2,$3,'notice.published',$4 FROM generate_series(1,160)`,
    [i, account("principal"), notice, marker]);
  const state = async () => Object.fromEntries((await owner.query<{ status: string; n: number }>(
    "SELECT status,count(*)::int AS n FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE ref=$1) GROUP BY status", [marker])).rows.map(r => [r.status, r.n]));
  const mine = () => count("SELECT count(*) FROM notification WHERE entity_id=$1 AND recipient_id=$2", [notice, account("student")]);
  assert.deepEqual(await state(), { queued: 160 });
  const pass = await hostedWorkerPass(40_000);
  assert.deepEqual(await state(), { succeeded: 160 }, "the old single batch of 10 a day would have needed 16 days");
  assert.ok(pass.elapsedMs < 40_000 && pass.complete, `${pass.elapsedMs} ms`);
  const jobs = pass.steps.jobs as { result: { batches: number; succeeded: number } };
  assert.ok(jobs.result.batches >= 16 && jobs.result.succeeded >= 160);
  assert.equal(await mine(), 160);
  // Two overlapping calls on what is left, then another: still nothing twice.
  await owner.query("UPDATE job SET status='queued',finished_at=NULL WHERE event_id IN (SELECT id FROM audit_event WHERE ref=$1 LIMIT 60)", [marker]);
  await Promise.all([hostedWorkerPass(40_000), hostedWorkerPass(40_000)]);
  assert.deepEqual([await state(), await mine()], [{ succeeded: 160 }, 160]);
});

test("a class alert that waited days is dropped, and yesterday's is still sent", async () => {
  const [old, recent] = [randomUUID(), randomUUID()];
  for (const [id, hours, minute] of [[old, 72, 1], [recent, 20, 2]] as const) {
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()-make_interval(hours=>$8::int,mins=>$9::int*10),now()-make_interval(hours=>$8::int,mins=>$9::int*10-5),'[)'),'cancelled',$7,now())`,
    [i, id, offering, f.section, account("faculty"), room, account("admin"), hours, minute]);
    await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) VALUES ($1,$2,$3,'class.cancelled',$4)", [i, account("admin"), id, marker]);
  }
  try {
    await hostedWorkerPass(40_000);
    const outcome = async (id: string) => (await owner.query("SELECT j.status,j.outcome FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=$1 AND j.rule_key='class-cancel-notify'", [id])).rows[0];
    assert.deepEqual(await outcome(old), { status: "skipped", outcome: { reason: "class_over" } });
    assert.deepEqual(await outcome(recent), { status: "succeeded", outcome: { notified: 1 } });
  } finally {
    await owner.query("DELETE FROM notification WHERE entity_id=ANY($1)", [[old, recent]]);
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [[old, recent]]);
    await owner.query("DELETE FROM class_session WHERE id=ANY($1)", [[old, recent]]);
  }
});

test("a notice or an attendance summary that waited too long is not announced; its record is untouched", async () => {
  const old = randomUUID(), fresh = randomUUID();
  for (const [id, days] of [[old, 8], [fresh, 6]] as const) {
    await owner.query(`INSERT INTO notice (institution_id,id,author_id,author_role,title,body,published_at) VALUES ($1,$2,$3,'principal',$4,'Fictional',now()-make_interval(days=>$5))`,
      [i, id, account("principal"), `Waited ${days} ${marker}`, days]);
    await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref,occurred_at) VALUES ($1,$2,$3,'notice.published',$4,now()-make_interval(days=>$5))",
      [i, account("principal"), id, marker, days]);
  }
  try {
    await hostedWorkerPass(40_000);
    const outcome = async (id: string) => (await owner.query("SELECT j.status,j.outcome->>'reason' AS reason FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=$1 AND j.rule_key='notice-published-notify'", [id])).rows[0];
    assert.deepEqual(await outcome(old), { status: "skipped", reason: "too_old" });
    assert.equal((await outcome(fresh)).status, "succeeded");
    assert.equal(await count("SELECT count(*) FROM notification WHERE entity_id=$1", [old]), 0);
  } finally {
    await owner.query("DELETE FROM notification WHERE entity_id=ANY($1)", [[old, fresh]]);
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [[old, fresh]]);
    await owner.query("DELETE FROM notice WHERE id=ANY($1)", [[old, fresh]]);
  }
});

test("news that is old, over or past its last day is not announced; work still waiting for someone is", async () => {
  const [past, soon, ended, open, asked] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()], made = [past, soon, ended, open, asked];
  const event = (id: string, action: string, days = 0) => owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref,occurred_at) VALUES ($1,$2,$3,$4,$5,now()-make_interval(days=>$6))", [i, account("admin"), id, action, marker, days]);
  for (const [id, hours] of [[past, -2], [soon, 48]] as const) {
    await owner.query("INSERT INTO meeting (institution_id,id,organizer_id,title,starts_at,agenda) VALUES ($1,$2,$3,$4,now()+make_interval(hours=>$5),'Fictional')", [i, id, account("admin"), `Meeting ${marker}`, hours]);
    await owner.query("INSERT INTO meeting_participant (institution_id,meeting_id,account_id) VALUES ($1,$2,$3)", [i, id, account("faculty")]);
    await event(id, "meeting.moved", 20);  // N6: moved long ago; only whether the meeting is still ahead counts
  }
  for (const [id, days] of [[ended, -1], [open, 0]] as const) {
    await owner.query(`INSERT INTO notice (institution_id,id,author_id,author_role,title,body,published_at,expires_on)
      SELECT $1,$2,$3,'principal',$4,'Fictional',now()-interval '2 days',(clock_timestamp() AT TIME ZONE timezone)::date+$5::int FROM institution WHERE id=$1`, [i, id, account("principal"), `Ends ${marker}`, days]);
    await event(id, "notice.published", 2);
  }
  // Only the age is looked at before anything else, so these events need no record behind them.
  const news = ["grade.published", "service_request.resolved", "service_request.declined", "attendance_correction.decided", "case.closed", "sport.player_selected", "sport.player_declined", "sport.announcement_posted"], waited = news.map(() => randomUUID());
  for (const [at, action] of news.entries()) await event(waited[at], action, 8);
  await owner.query("INSERT INTO service_request (institution_id,id,student_id,category,description,status,created_at) VALUES ($1,$2,$3,'library','Fictional','submitted',now()-interval '30 days')", [i, asked, account("student")]);
  await event(asked, "service_request.submitted", 30);
  try {
    await hostedWorkerPass(40_000);
    const outcomes = async (id: string) => (await owner.query<{ got: string }>("SELECT coalesce(j.outcome->>'reason',j.status) AS got FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=$1 ORDER BY j.rule_key", [id])).rows.map(r => r.got);
    assert.deepEqual([await outcomes(past), await outcomes(soon)], [["meeting_over"], ["succeeded"]]);
    assert.deepEqual([await outcomes(ended), await outcomes(open)], [["notice_ended"], ["succeeded"]], "a notice counts through its last day");
    for (const [at, action] of news.entries()) assert.deepEqual(await outcomes(waited[at]), ["too_old"], action);
    assert.deepEqual(await outcomes(asked), ["succeeded", "succeeded"], "a request nobody has looked at for a month still reaches the office");
    assert.equal(await count("SELECT count(*) FROM notification WHERE entity_id=ANY($1)", [[past, ended, ...waited]]), 0);
  } finally {
    await owner.query("DELETE FROM notification WHERE entity_id=ANY($1)", [made]);
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [[...made, ...waited]]);
    await owner.query("DELETE FROM service_request WHERE id=$1", [asked]);
    await owner.query("DELETE FROM meeting_participant WHERE meeting_id=ANY($1)", [[past, soon]]);
    await owner.query("DELETE FROM meeting WHERE id=ANY($1)", [[past, soon]]);
    await owner.query("DELETE FROM notice WHERE id=ANY($1)", [[ended, open]]);
  }
});

test("draining stops in time: a slow queue leaves its share for the next step and holds no unfinished claim", async () => {
  let clock = 0;
  const now = () => clock;
  let batches = 0;
  const slow = () => drainBatches(20_000, 10, async () => { batches++; clock += 3_000; return { done: 10 }; }, undefined, now);
  assert.deepEqual(await slow(), { batches: 6, done: 60 }, "a seventh 3-second batch would have ended after 20 s");
  assert.equal(batches, 6);
  clock = 50_000;
  assert.deepEqual(await drainBatches(20_000, 10, async () => ({ done: 10 }), undefined, now), { batches: 1, done: 10 }, "one batch always runs");
  assert.deepEqual(await drainBatches(Infinity, 10, async () => ({ done: 9 }), undefined, now), { batches: 1, done: 9 }, "a batch that is not full ends it");

  // The pass hands each step its share of what is left.
  clock = 0;
  const until: Record<string, number> = {};
  const pass = await runWorkerPass(hostedWorkerSteps().map(step => ({ ...step, run: async (end: number) => { until[step.name] = end; clock += end > clock ? (end - clock) : 0; } })), { budgetMs: 40_000, now });
  assert.deepEqual(until, { schedules: 16_000, jobs: 30_400, channels: 37_120, feeds: 40_000 });
  assert.deepEqual([pass.steps.schedules.status, pass.steps.jobs.status, pass.steps.channels.status], ["done", "done", "done"], "even when every queue is endless, email still gets its turn");
});

test("a pass that runs out of time leaves the schedules it did not start due, and they come first next time", async () => {
  const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
  try {
    await owner.query("UPDATE worker_schedule SET next_run_at=clock_timestamp()+interval '1 hour' WHERE key NOT LIKE 'test-%'");
    await owner.query(`INSERT INTO worker_schedule (key,title,every,next_run_at) VALUES ('test-a','Test','1 hour',clock_timestamp()-interval '3 minutes'),
      ('test-b','Test','1 hour',clock_timestamp()-interval '2 minutes')`);
    const order: string[] = [];
    const handlers = { "test-a": async () => { order.push("a"); return 1; }, "test-b": async () => { order.push("b"); return 1; } };
    assert.deepEqual(await runSchedules(worker, handlers, Date.now()), { "test-a": 1 });
    assert.equal((await owner.query("SELECT next_run_at<clock_timestamp() AS due FROM worker_schedule WHERE key='test-b'")).rows[0].due, true);
    assert.deepEqual(await runSchedules(worker, handlers), { "test-b": 1 });
    assert.deepEqual(order, ["a", "b"]);
  } finally {
    await worker.end();
  }
});

test("old bus positions are deleted by the nightly pass, recent ones stay, and only the worker may do it", async () => {
  await assert.rejects(db.query("SELECT public.transport_position_purge()"), (e: { code?: string }) => e.code === "42501");
  // Positions without a trip behind them: only their age matters to the clean-up.
  const trip = randomUUID(), client = await owner.connect();
  await client.query("BEGIN");
  await client.query("SET LOCAL session_replication_role=replica");
  await client.query(`INSERT INTO transport_position (institution_id,trip_id,vehicle_id,source,observed_at,latitude,longitude)
    SELECT $1,$2,$2,'simulated',now()-make_interval(hours=>h),12.25,76.62 FROM unnest(ARRAY[1,167,169,400]) h`, [i, trip]);
  await client.query("COMMIT");
  client.release();
  try {
    await owner.query("UPDATE worker_schedule SET next_run_at=clock_timestamp() WHERE key='transport-upkeep'");
    const pass = await hostedWorkerPass(40_000);
    assert.ok(Number((pass.steps.schedules as { result: Record<string, unknown> }).result["transport-upkeep"]) >= 2);
    assert.deepEqual((await owner.query("SELECT round(extract(epoch FROM now()-observed_at)/3600)::int AS h FROM transport_position WHERE trip_id=$1 ORDER BY h", [trip])).rows.map(r => r.h), [1, 167]);
  } finally {
    await owner.query("DELETE FROM transport_position WHERE trip_id=$1", [trip]);
  }
});
