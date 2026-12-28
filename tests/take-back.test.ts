// covers: AD-020, DH-032, LE-007, ID-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { WorkflowError } from "../lib/assignments";
import { assignCase, cases, openCase, takeBackLetter } from "../lib/cases";
import { assignRequest, createRequest, draftNotice, markNoticesRead, noticeFile, noticePage, notices, publishNotice, requests, takeBackRequest, withdrawNotice } from "../lib/connected";
import { parts } from "../lib/data-copy";
import { db, joinTransaction } from "../lib/db";
import { saveMarks } from "../lib/internal-marks";
import { recordHistories } from "../lib/record-history";
import { workflowFlow } from "../lib/reporting";
import { decideLeave, leaveQueue, myLeave, requestLeave, takeBackLeave } from "../lib/staff-leave";
import { decideJoinRequests, sectionRequests, undoApproval } from "../lib/student-admission";
import { onlyFor, STALE } from "../lib/workflow-error";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), i = f.institution, tag = randomUUID().slice(0, 6), joiners: string[] = [];
const one = (alias: string) => as.get(alias)!;
const rejects = (run: () => Promise<unknown>, pattern: RegExp) => assert.rejects(async () => run(), (e: unknown) => e instanceof WorkflowError && pattern.test(e.message));
/** Somebody else, at this college and at another, gets the words for an old page: never that the record exists. */
const stale = new RegExp(`^${STALE.replace(/\./g, "\\.")}$`);
const steps = async (id: string) => (await owner.query("SELECT action FROM audit_event WHERE entity_id=$1 ORDER BY id", [id])).rows.map(r => r.action);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
});
after(async () => {
  const like = `%${tag}%`;
  try {
    await owner.query("DELETE FROM notification WHERE entity_id IN (SELECT id FROM notice WHERE title LIKE $1)", [like]);
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id IN (SELECT id FROM notice WHERE title LIKE $1 UNION SELECT id FROM service_request WHERE description LIKE $1 UNION SELECT id FROM case_record WHERE body LIKE $1))", [like]);
    for (const [table, column] of [["notice", "title"], ["service_request", "description"], ["case_record", "body"], ["staff_leave", "reason"]]) await owner.query(`DELETE FROM ${table} WHERE ${column} LIKE $1`, [like]);
    await owner.query("DELETE FROM internal_mark WHERE student_id=ANY($1)", [joiners]);
    await owner.query("DELETE FROM internal_assessment WHERE name LIKE $1", [like]);
    await owner.query("DELETE FROM signup_request WHERE account_id=ANY($1)", [joiners]);
    await owner.query("DELETE FROM person_detail WHERE account_id=ANY($1)", [joiners]);
    await owner.query("DELETE FROM student_admission WHERE email=ANY($1)", [joiners.map(p => `${p}@nexus.example.invalid`)]);
    await owner.query("DELETE FROM roster WHERE account_id=ANY($1)", [joiners]);
    await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [joiners]);
  } finally { await Promise.all([db.end(), owner.end()]); }
});

test("a teacher takes back leave until the head decides, and can ask for the same day again", async () => {
  const teacher = one("faculty"), ask = () => requestLeave(teacher, { kind: "Casual leave", from: "2099-04-06", to: "2099-04-06", halfDay: false, reason: `Plan ${tag}` });
  const first = await ask();
  for (const who of ["replacement", "tenant"]) await rejects(() => takeBackLeave({ ...one(who), role: "faculty" }, { leave: first }), stale);
  await rejects(() => takeBackLeave(one("hod"), { leave: first }), /^Only a teacher can do this\.$/);
  await Promise.all([takeBackLeave(teacher, { leave: first }), takeBackLeave(teacher, { leave: first })]);
  assert.deepEqual(await steps(first), ["leave.requested", "leave.withdrawn"], "a double press is one step");
  assert.equal((await myLeave(teacher)).find(l => l.id === first)?.state, "withdrawn", "it stays in the list");
  assert.ok(!(await leaveQueue(one("hod"))).some(l => l.id === first));
  await rejects(() => decideLeave(one("hod"), { leave: first, decision: "approve" }), /took this request back/);
  const second = await ask();
  await decideLeave(one("hod"), { leave: second, decision: "approve" });
  await rejects(() => takeBackLeave(teacher, { leave: second }), /already decided/);
  // The head and the teacher at the same moment: one of them wins and the record says which.
  const third = await requestLeave(teacher, { kind: "Casual leave", from: "2099-04-13", to: "2099-04-13", halfDay: false, reason: `Plan ${tag}` });
  const race = await Promise.allSettled([takeBackLeave(teacher, { leave: third }), decideLeave(one("hod"), { leave: third, decision: "approve" })]);
  assert.deepEqual(race.map(r => r.status).sort(), ["fulfilled", "rejected"]);
});

test("a student takes back a request and a letter until the office takes them up", async () => {
  const student = one("student"), office = one("admin");
  const asked = await createRequest(student, `Transfer letter ${tag}`);
  for (const who of ["outsider", "tenant"]) await rejects(() => takeBackRequest({ ...one(who), role: "student" }, asked), stale);
  await rejects(() => takeBackRequest(office, asked), /^Only a student can do this\.$/);
  await takeBackRequest(student, asked); await takeBackRequest(student, asked);
  const mine = (await requests(student)).find(r => r.id === asked)!;
  assert.deepEqual([mine.withdrawn, mine.handler], [true, null]);
  assert.ok(!(await requests(office, "all", { open: true })).some(r => r.id === asked), "it no longer waits at the office");
  assert.deepEqual((await recordHistories(student, "service_request", [asked])).get(asked)!.map(s => s.label), ["Submitted", "Taken back by the student"]);
  const taken = await createRequest(student, `Fee letter ${tag}`);
  await assignRequest(office, taken, office.account);
  await rejects(() => takeBackRequest(student, taken), /already taken up/);

  const letter = () => openCase(student, { kind: "letter", title: "Leave request", body: `Two days ${tag}` });
  const sent = await letter();
  for (const who of ["outsider", "faculty", "tenant"]) await rejects(() => takeBackLetter(one(who), { case: sent }), stale);
  await takeBackLetter(student, { case: sent }); await takeBackLetter(student, { case: sent });
  assert.equal((await cases(student, "letter")).find(k => k.id === sent)?.withdrawn, true);
  assert.ok(!(await cases(office, "letter", { open: true })).some(k => k.id === sent));
  assert.deepEqual(await steps(sent), ["case.opened", "case.withdrawn"]);
  await rejects(() => assignCase(office, { case: sent, assignee: office.account }), /changed|unavailable|out of date/);
  const second = await letter();
  await assignCase(office, { case: second, assignee: office.account });
  await rejects(() => takeBackLetter(student, { case: second }), /already taken up/);
  // Only letters: a grievance is not taken back this way.
  const grievance = await openCase(student, { kind: "grievance", title: "Fictional", body: `Fictional ${tag}` });
  await rejects(() => takeBackLetter(student, { case: grievance }), stale);
});

test("what was taken back is not counted as declined by the office, and the person's own copy says who ended it", async () => {
  const student = one("student"), today = new Date(), span = (days: number) => new Date(+today + days * 86400000).toISOString().slice(0, 10);
  const figures = async () => (await workflowFlow(one("admin"), { from: span(-2), to: span(2) })).filter(r => r.workflow === "request" || r.workflow === "letter").map(r => [r.workflow, r.submitted, r.declined, r.resubmitted]);
  const before = await figures();
  await takeBackRequest(student, await createRequest(student, `Second thoughts ${tag}`));
  await takeBackLetter(student, { case: await openCase(student, { kind: "letter", title: "Leave request", body: `Second thoughts ${tag}` }) });
  assert.deepEqual(await figures(), before);
  const leave = await requestLeave(one("faculty"), { kind: "Casual leave", from: "2099-05-04", to: "2099-05-04", halfDay: false, reason: `Copy ${tag}` });
  await takeBackLeave(one("faculty"), { leave });
  const states = async (who: Scope, title: string, words: string) => (await db.query<Record<string, unknown>>(parts.find(p => p.title === title)!.sql, [who.institution, who.account])).rows.filter(r => Object.values(r).includes(words)).map(r => r.State);
  assert.deepEqual([await states(student, "Requests to the office", `Second thoughts ${tag}`), await states(student, "Cases you opened", `Second thoughts ${tag}`), await states(one("faculty"), "Leave you asked for", `Copy ${tag}`)],
    [["taken back"], ["taken back"], ["taken back"]]);
});

test("an author withdraws a notice: readers see that, nobody else does, its file closes and the words stay with the author", async () => {
  const teacher = one("faculty"), student = one("student"), title = `Room change ${tag}`;
  const id = await draftNotice(teacher, title, "Meet in the old hall.", f.offering, { files: [{ filename: "map.txt", mime: "text/plain", bytes: Buffer.from("Fictional map") }] }, { publish: true });
  // The student has read it; a second student of the class has only been told.
  await owner.query(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) SELECT $1,x,(SELECT max(id) FROM audit_event WHERE entity_id=$2 AND action='notice.published'),'notice',$2,'New notice'
    FROM unnest($3::text[]) x`, [i, id, [student.account, one("outsider").account]]);
  await markNoticesRead(student);
  const file = (await notices(student, "published")).find(n => n.id === id)!.files[0].id;
  assert.ok(await noticeFile(student, file));
  for (const who of ["replacement", "hod", "admin", "tenant", "student"]) await rejects(() => withdrawNotice(one(who), id), stale);
  await Promise.all([withdrawNotice(teacher, id), withdrawNotice(teacher, id)]);
  assert.deepEqual(await steps(id), ["notice.drafted", "notice.published", "notice.withdrawn"]);
  const shown = async (who: Scope, filter: "all" | "published" | "draft" = "all") => (await noticePage(who, filter)).records.find(n => n.id === id);
  const seen = (await shown(student))!;
  assert.ok(seen.withdrawn_at && seen.title === title);
  assert.deepEqual([seen.body, seen.files], ["", []], "the old words are not repeated to a reader");
  assert.equal(await shown(one("outsider")), undefined, "somebody who never opened it is not shown it");
  assert.equal(await noticeFile(student, file), undefined);
  assert.ok(!(await notices(student, "published")).some(n => n.id === id), "home and search never list it");
  const own = (await shown(teacher, "published"))!;
  assert.deepEqual([own.body, !!own.first_posted_at, own.files.length], ["Meet in the old hall.", true, 1]);
  assert.equal(await shown(teacher, "draft"), undefined, "it is not a draft again");
  await rejects(() => publishNotice(teacher, id), /withdrew this notice/);
  await rejects(async () => { throw new WorkflowError((await owner.query("UPDATE notice SET published_at=now() WHERE id=$1", [id]).catch(e => e)).constraint); }, /notice_withdrawn/);
  const draft = await draftNotice(teacher, `${title} B`, "x", f.offering);
  await rejects(() => withdrawNotice(teacher, draft), stale);
});

test("an approver undoes their own approval within minutes, before the student used the class; nobody else can", async () => {
  const join = async (n: number) => {
    const person = `${randomUUID()}-u`, request = randomUUID();
    joiners.push(person);
    await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,$2,$3,true)`, [person, `Undo ${n}`, `${person}@nexus.example.invalid`]);
    await owner.query("INSERT INTO signup_request(institution_id,id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,$4,$5,3,$6,$7)",
      [i, request, person, `Undo ${n}`, `4UN${tag}${n}`.toUpperCase(), f.section, f.term]);
    return { person, request };
  };
  const teacher = one("faculty"), approve = (request: string, who = teacher) => decideJoinRequests(who, { requests: [request], decision: "approved" });
  const access = async (person: string) => (await owner.query(`SELECT (SELECT count(*) FROM membership WHERE account_id=$1 AND ended_at IS NULL)::int AS posts,
    (SELECT count(*) FROM roster WHERE account_id=$1 AND ended_at IS NULL)::int AS classes,(SELECT count(*) FROM person_detail WHERE account_id=$1 AND usn IS NOT NULL)::int AS usn`, [person])).rows[0];
  const a = await join(1);
  await rejects(() => undoApproval(teacher, { request: a.request }), stale);
  await approve(a.request);
  assert.equal((await sectionRequests(teacher)).find(r => r.id === a.request)?.undo, true);
  assert.equal((await sectionRequests(one("admin"))).find(r => r.id === a.request)?.undo, false, "the office sees no undo for somebody else's decision");
  for (const who of ["admin", "hod", "replacement"]) await rejects(() => undoApproval(one(who), { request: a.request }), stale);
  await rejects(() => undoApproval(one("student"), { request: a.request }), /^Only a teacher, a department head or the college office can do this\.$/);
  await rejects(() => undoApproval({ ...one("tenant"), role: "faculty" }, { request: a.request }), stale);
  await undoApproval(teacher, { request: a.request });
  assert.deepEqual(await access(a.person), { posts: 0, classes: 0, usn: 0 });
  assert.equal((await sectionRequests(teacher)).find(r => r.id === a.request)?.state, "pending", "the request waits again");
  await approve(a.request);
  assert.equal((await access(a.person)).posts, 1, "and can be approved again");
  assert.deepEqual(await steps(a.request), ["signup.approved", "signup.approval_undone", "signup.approved"]);
  await owner.query("UPDATE signup_request SET decided_at=now()-interval '11 minutes' WHERE id=$1", [a.request]);
  await rejects(() => undoApproval(teacher, { request: a.request }), /no longer be undone/);
  assert.equal((await access(a.person)).posts, 1);
});

test("undoing an approval while a teacher saves that student's mark: whoever is second is refused in plain words", async () => {
  const teacher = one("faculty"), assessment = randomUUID();
  await owner.query("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by) VALUES ($1,$2,$3,$4,30,$5)", [i, assessment, f.offering, `Race ${tag}`, teacher.account]);
  const join = async (n: number) => {
    const person = `${randomUUID()}-u`, request = randomUUID();
    joiners.push(person);
    await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,$2,$3,true)`, [person, `Race ${n}`, `${person}@nexus.example.invalid`]);
    await owner.query("INSERT INTO signup_request(institution_id,id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,$4,$5,3,$6,$7)", [i, request, person, `Race ${n}`, `4RC${tag}${n}`.toUpperCase(), f.section, f.term]);
    await decideJoinRequests(teacher, { requests: [request], decision: "approved" });
    return { undo: () => undoApproval(teacher, { request }), save: () => saveMarks(teacher, { assessment, entries: [{ student: person, value: "21" }] }),
      state: async () => (await owner.query(`SELECT (SELECT count(*) FROM internal_mark WHERE student_id=$1)::int AS marks,(SELECT count(*) FROM roster WHERE account_id=$1 AND ended_at IS NULL)::int>0 AS on_class,
        (SELECT state FROM signup_request WHERE id=$2) AS request`, [person, request])).rows[0] };
  };
  // Two real connections: the first step is done but not finished (no COMMIT yet) when the second one starts and has to wait for it.
  const race = async (first: () => Promise<unknown>, second: () => Promise<unknown>) => {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const { rows: [{ pid }] } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await joinTransaction(client, first);
      const late = second().then(() => null, (error: unknown) => error);
      for (let tries = 0; ; tries++) {
        if ((await owner.query("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))", [pid])).rowCount) break;
        assert.ok(tries < 200, "the second one waits for the first");
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      await client.query("COMMIT");
      return await late;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  };
  const a = await join(1), undone = await race(a.save, a.undo);
  assert.ok(undone instanceof WorkflowError && /the student has already used the class/.test(undone.message), String(undone));
  assert.deepEqual(await a.state(), { marks: 1, on_class: true, request: "approved" });
  const b = await join(2), saved = await race(b.undo, b.save);
  assert.ok(saved instanceof WorkflowError && /only for students currently on this course/.test(saved.message), String(saved));
  assert.deepEqual(await b.state(), { marks: 0, on_class: false, request: "pending" });
});

test("undoing the approval of somebody who studied here before gives their record back its USN, semester and phone", async () => {
  const person = `${randomUUID()}-u`, request = randomUUID(), before = { usn: `4OL${tag}1`.toUpperCase(), semester: 7, phone: "+919900000001" };
  joiners.push(person);
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,'Earlier Student',$2,true)`, [person, `${person}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role,ended_at) VALUES ($1,$2,'student',now()-interval '300 days')", [i, person]);
  await owner.query("INSERT INTO person_detail (institution_id,account_id,usn,semester,phone) VALUES ($1,$2,$3,$4,$5)", [i, person, before.usn, before.semester, before.phone]);
  await owner.query("INSERT INTO signup_request (institution_id,id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,'Earlier Student',$4,3,$5,$6)", [i, request, person, before.usn, f.section, f.term]);
  const detail = async () => (await owner.query("SELECT usn,semester,phone FROM person_detail WHERE account_id=$1", [person])).rows[0];
  const teacher = one("faculty");
  await decideJoinRequests(teacher, { requests: [request], decision: "approved" });
  assert.deepEqual(await detail(), { usn: before.usn, semester: 3, phone: null });
  await undoApproval(teacher, { request });
  assert.deepEqual(await detail(), before);
  assert.equal((await owner.query("SELECT details_before FROM signup_request WHERE id=$1", [request])).rows[0].details_before, null, "kept only while it can be undone");
  // A correction made after the approval is not overwritten.
  await decideJoinRequests(teacher, { requests: [request], decision: "approved" });
  await owner.query("UPDATE person_detail SET usn=$2 WHERE account_id=$1", [person, `4OL${tag}2`.toUpperCase()]);
  await undoApproval(teacher, { request });
  assert.equal((await detail()).usn, `4OL${tag}2`.toUpperCase());
});

test("a refusal names who can do the step", () => {
  assert.equal(onlyFor("admin").message, "Only the college office can do this.");
  assert.equal(onlyFor("faculty", "hod").message, "Only a teacher or a department head can do this.");
});
