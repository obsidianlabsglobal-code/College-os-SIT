// covers: DH-002, SA-021
// Changing a subject's teacher: the coming classes and the open attendance corrections follow, so nobody is left unable to act.
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeClass, changedClasses, facultyAttendanceWork, sessionDetail, upcomingRoomChanges } from "../lib/academic-day";
import { notifications, runJobs } from "../lib/automation";
import { setSubjectTeachers } from "../lib/class-subjects";
import { corrections, decideCorrection, departmentCorrections, requestCorrection } from "../lib/corrections";
import { fixtures as f, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const [i, tag] = [f.institution, randomUUID().slice(0, 6)];
const [section, course, offering, other, room] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const people: Record<string, string> = {};
const as = (who: string, role: Scope["role"], institution = i): Scope => ({ institution, account: people[who], role });

async function person(alias: string, role: string) {
  const id = people[alias] = randomUUID();
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())`, [id, `Handover ${alias} ${tag}`, `handover-${alias}-${tag}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3)", [i, id, role]);
}
async function klass(teacher: string, from: string, opts: { of?: string; pending?: string; series?: string } = {}) {
  const id = randomUUID();
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,teacher_pending,recorded_after)
    VALUES ($1,$2,$3,$4,$5,$6,$7,tstzrange(clock_timestamp()+$8::interval,clock_timestamp()+$8::interval+interval '50 minutes'),'published',$6,now(),$9,true)`,
  [i, id, opts.series ?? randomUUID(), opts.of ?? offering, section, people[teacher], room, from, opts.pending ?? null]);
  return id;
}
const holder = async (session: string) => (await owner.query("SELECT faculty_id FROM class_session WHERE id=$1", [session])).rows[0].faculty_id;

before(async () => {
  for (const alias of ["hod", "admin"]) people[alias] = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  for (const alias of ["old", "next", "third"]) await person(alias, "faculty");
  await person("learner", "student");
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `Handover ${tag}`]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Not recorded')", [i, room, `Handover ${tag}`]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4),($1,$5,$3,$6)", [i, course, f.department, `Circuits ${tag}`, other, `Machines ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5),($1,$6,$6,$4,$5)", [i, offering, course, section, f.term, other]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty'),($1,$2,$4,'student')", [i, offering, people.old, people.learner]);
});
after(async () => {
  await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE actor_id=ANY($1))", [Object.values(people)]).catch(() => undefined);
  await owner.end();
  await db.end();
});

test("a new teacher takes over the coming classes and can record them; clashes, pending teachers and co-teaching are left and counted", async () => {
  const [soon, later, clash] = [await klass("old", "1 day"), await klass("old", "8 days"), await klass("old", "3 days")];
  await klass("next", "3 days", { of: other });
  const pending = await klass("old", "5 days", { pending: "Dr Not Joined" });
  await assert.rejects(async () => setSubjectTeachers(as("next", "faculty"), { offering, teachers: [people.next] }), /unavailable|out of date|can do this/);
  await assert.rejects(async () => setSubjectTeachers(as("admin", "admin", f.otherInstitution), { offering, teachers: [people.next] }), /unavailable|out of date|can do this/);
  assert.equal(await holder(soon), people.old, "a refused change moves nothing");

  assert.deepEqual(await setSubjectTeachers(as("hod", "hod"), { offering, teachers: [people.next] }), { moved: 2, left: 1 });
  assert.deepEqual([await holder(soon), await holder(later), await holder(clash), await holder(pending)], [people.next, people.next, people.old, people.old]);
  assert.deepEqual(await setSubjectTeachers(as("hod", "hod"), { offering, teachers: [people.next] }), { moved: 0, left: 1 }, "repeating it changes nothing");

  // The class starts: the new teacher sees it, records it; the earlier teacher cannot.
  await owner.query("UPDATE class_session SET slot=tstzrange(clock_timestamp()-interval '20 minutes',clock_timestamp()+interval '30 minutes') WHERE id=$1", [soon]);
  assert.ok((await facultyAttendanceWork(as("next", "faculty"), new Date().toISOString().slice(0, 10))).some(row => row.id === soon));
  const { row } = (await sessionDetail(as("next", "faculty"), soon))!;
  const marks = [{ student: people.learner, status: "absent" }];
  await assert.rejects(changeClass(as("old", "faculty"), { operation: "attendance", session: soon, revision: row.revision, reason: "", marks }));
  await changeClass(as("next", "faculty"), { operation: "attendance", session: soon, revision: row.revision, reason: "", marks });

  // Two teachers now share the subject: NEXUS cannot tell who takes which class, so it says how many still need one.
  assert.deepEqual(await setSubjectTeachers(as("admin", "admin"), { offering, teachers: [people.old, people.third] }), { moved: 0, left: 1 });
});

test("an attendance correction for a teacher who no longer teaches the course goes to its current teachers", async () => {
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND role='faculty'", [i, offering]);
  await owner.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty'),($1,$2,$4,'faculty')
    ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL`, [i, offering, people.old, people.third]);
  const held = await klass("old", "-2 days");
  const { row } = (await sessionDetail(as("old", "faculty"), held))!;
  await changeClass(as("old", "faculty"), { operation: "attendance", session: held, revision: row.revision, reason: "", marks: [{ student: people.learner, status: "absent" }] });
  const request = await requestCorrection(as("learner", "student"), { session: held, reason: "I was in class" });

  // While the teacher who held the class still teaches the course, only they decide.
  assert.equal((await corrections(as("third", "faculty"))).length, 0);
  await assert.rejects(decideCorrection(as("third", "faculty"), { correction: request, decision: "accept", reason: "Seen" }), /unavailable|out of date|can do this/);
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, offering, people.old]);
  await assert.rejects(decideCorrection(as("old", "faculty"), { correction: request, decision: "accept", reason: "Seen" }), /unavailable|out of date|can do this/);
  await assert.rejects(decideCorrection(as("next", "faculty"), { correction: request, decision: "accept", reason: "Seen" }), /unavailable|out of date|can do this/, "a teacher of another course never decides");
  assert.deepEqual((await corrections(as("third", "faculty"))).map(c => c.id), [request]);
  await decideCorrection(as("third", "faculty"), { correction: request, decision: "accept", reason: "Seen" });
  assert.equal((await sessionDetail(as("learner", "student"), held))!.row.attendance, "present");
  await assert.rejects(decideCorrection(as("third", "faculty"), { correction: request, decision: "accept", reason: "Again" }), /unavailable|out of date|can do this/);
});

const drain = async () => { for (let n = 0; n < 50 && Object.values(await runJobs({ worker: "handover-test" })).some(Boolean); n++); };
const teachers = async (...who: string[]) => {
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND role='faculty'", [i, offering]);
  for (const one of who) await owner.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')
    ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL`, [i, offering, people[one]]);
};

test("a class moved or given a new room just before its subject changes teacher: students are still told, and Home still shows it", async () => {
  await teachers("old");
  await owner.query("UPDATE class_session SET state='cancelled',change_reason='Test over' WHERE institution_id=$1 AND section_id=$2 AND lower(slot)>now()", [i, section]);
  const spare = randomUUID(), tomorrow = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 86400000));
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',60)", [i, spare, `Handover spare ${tag}`]);
  await owner.query("INSERT INTO teaching_room_alternative (institution_id,source_room_id,replacement_room_id) VALUES ($1,$2,$3)", [i, room, spare]);
  const admin = as("admin", "admin"), learner = as("learner", "student");
  // The second one waits on another day until it is put at 09:00: at some hours of the night "28 hours from now" is 07:00 tomorrow, where the first one goes.
  const [moved, rehoused, twice] = [await klass("old", "26 hours"), await klass("old", "74 hours"), await klass("old", "50 hours")];
  await changeClass(admin, { operation: "move", session: moved, revision: 0, start: `${tomorrow}T07:00`, end: `${tomorrow}T07:50`, reason: "Fictional seminar" });
  await owner.query("UPDATE class_session SET slot=tstzrange(($2||'T09:00')::timestamp AT TIME ZONE 'Asia/Kolkata',($2||'T09:50')::timestamp AT TIME ZONE 'Asia/Kolkata') WHERE id=$1", [rehoused, tomorrow]);
  await changeClass(admin, { operation: "move-room", session: rehoused, revision: 0, room: spare, reason: "Fictional repair" });
  await changeClass(admin, { operation: "move-room", session: twice, revision: 0, room: spare, reason: "Fictional repair" });

  // Both before the jobs run: the subject passes to another teacher, twice.
  assert.deepEqual(await setSubjectTeachers(as("hod", "hod"), { offering, teachers: [people.next] }), { moved: 3, left: 0 });
  assert.deepEqual(await setSubjectTeachers(as("hod", "hod"), { offering, teachers: [people.third] }), { moved: 3, left: 0 });
  // A page opened before the handover is still refused; a real later change still replaces the earlier message.
  await assert.rejects(changeClass(admin, { operation: "cancel", session: twice, revision: 1, reason: "Fictional" }), /This class changed\. Refresh/);
  await changeClass(admin, { operation: "cancel", session: twice, revision: 3, reason: "Fictional holiday" });
  await drain();
  const inbox = async (session: string) => (await notifications(learner)).filter(n => n.entity_id === session).map(n => n.title.split(":")[0]);
  assert.deepEqual([await inbox(moved), await inbox(rehoused), await inbox(twice)], [["Class moved"], ["Room changed"], ["Class cancelled"]]);
  assert.deepEqual((await upcomingRoomChanges(learner)).map(c => c.id), [rehoused], "Home's panel keeps the new room");
  const changes = new Map((await changedClasses(learner)).map(c => [c.id, c.change]));
  assert.deepEqual([changes.get(moved), changes.get(rehoused)], ["time", "room"], "and each change keeps its own words");
});

test("a correction alerts and names the teachers who can decide it, not one who has left", async () => {
  await teachers("old", "third");
  const held = await klass("old", "-3 days");
  const { row } = (await sessionDetail(as("old", "faculty"), held))!;
  await changeClass(as("old", "faculty"), { operation: "attendance", session: held, revision: row.revision, reason: "", marks: [{ student: people.learner, status: "absent" }] });
  const named = async () => (await departmentCorrections(as("hod", "hod"))).find(c => c.offering === offering)?.teachers;
  const alerted = async (who: string) => (await notifications(as(who, "faculty"))).filter(n => n.kind === "correction").map(n => n.entity_id);
  const request = await requestCorrection(as("learner", "student"), { session: held, reason: "I was in class" });
  assert.deepEqual(await named(), [`Handover old ${tag}`], "while they teach the course, the teacher who held the class");
  await teachers("third", "next");   // the teacher who held it leaves before the alert goes out
  await drain();
  assert.deepEqual([await alerted("old"), await alerted("third"), await alerted("next")], [[], [request], [request]]);
  assert.equal((await owner.query("SELECT 1 FROM notification WHERE entity_id=$1 AND recipient_id=$2", [request, people.old])).rowCount, 0);
  assert.deepEqual(await named(), [`Handover next ${tag}`, `Handover third ${tag}`]);
  await teachers("third");
  assert.deepEqual(await alerted("next"), [], "somebody who left the subject no longer sees it");
  await teachers();
  assert.deepEqual(await named(), [], "nobody teaches it now");
  await teachers("third");
  await decideCorrection(as("third", "faculty"), { correction: request, decision: "decline", reason: "Not in class" });
});

test("N3: a class already running, or held this week and not recorded, passes to the new teacher; recorded and older ones do not move", async () => {
  await teachers("old");
  await owner.query("UPDATE class_session SET state='cancelled',change_reason='Test over' WHERE institution_id=$1 AND section_id=$2 AND state='published'", [i, section]);
  await owner.query("UPDATE class_session SET slot=tstzrange(lower(slot)-interval '5 days',upper(slot)-interval '5 days') WHERE institution_id=$1 AND faculty_id=$2 AND state='conducted'", [i, people.next]);
  const running = await klass("old", "-10 minutes"), yesterday = await klass("old", "-26 hours"), recorded = await klass("old", "-50 hours"), old = await klass("old", "-9 days");
  const marks = [{ student: people.learner, status: "present" }];
  const save = async (who: string, session: string, revision?: number) => changeClass(as(who, "faculty"), { operation: "attendance", session, reason: "", marks,
    revision: revision ?? (await owner.query("SELECT revision FROM class_session WHERE id=$1", [session])).rows[0].revision });
  await save("old", recorded);

  assert.deepEqual(await setSubjectTeachers(as("hod", "hod"), { offering, teachers: [people.next] }), { moved: 2, left: 0 });
  assert.deepEqual([await holder(running), await holder(yesterday), await holder(recorded), await holder(old)], [people.next, people.next, people.old, people.old]);
  const today = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date());
  const queue = (await facultyAttendanceWork(as("next", "faculty"), today)).filter(row => row.state === "published").map(row => row.id);
  assert.ok(queue.includes(running) && queue.includes(yesterday), "both are waiting in the new teacher's attendance queue");
  await assert.rejects(save("old", running), /unavailable|out of date|can do this/, "the earlier teacher's access ended with the subject");
  await assert.rejects(save("next", running, 0), /This class changed/, "a page opened before the change is refused");
  await save("next", running);
  assert.equal((await sessionDetail(as("learner", "student"), running))!.row.attendance, "present");

  // Several teachers, or one who was teaching elsewhere at that time: nobody is guessed, and the office is told that a started class is stuck.
  const second = await klass("next", "-3 hours"), clash = await klass("third", "-3 hours", { of: other });
  assert.deepEqual(await setSubjectTeachers(as("hod", "hod"), { offering, teachers: [people.old, people.third] }), { moved: 0, left: 2, started: 2 });
  assert.deepEqual(await setSubjectTeachers(as("hod", "hod"), { offering, teachers: [people.third] }), { moved: 1, left: 1, started: 1 });
  assert.equal(await holder(second), people.next);
  await owner.query("UPDATE class_session SET state='cancelled',change_reason='Test over' WHERE id=$1", [clash]);
  assert.deepEqual(await setSubjectTeachers(as("hod", "hod"), { offering, teachers: [people.third] }), { moved: 1, left: 0 });
  assert.equal(await holder(second), people.third);
});
