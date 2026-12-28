// covers: AD-018, AD-022, LE-004, LE-005, AD-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { cases } from "../lib/cases";
import { CLOSED_REQUESTS_SHOWN, markNoticesRead, noticePage, NOTICES_SHOWN, requestPage, requests } from "../lib/connected";
import { db } from "../lib/db";
import { auditEvents, departmentResourceDemand, qualityIndicators, resourcePlanning } from "../lib/reporting";
import type { Scope } from "../lib/scope";
import { myWork } from "../lib/work";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

// Small defects from docs/operation-nexus-ascension/PROBLEM_REGISTRY.md: PR-011 to PR-014 and PR-018. Fictional records only.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), tag = randomUUID().slice(0, 8), room = randomUUID(), i = f.institution;
const notice = (n: number) => `Notice ${tag} ${String(n).padStart(2, "0")}`;
const made: string[] = [];

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) as.set(alias, { role, institution: i,
    account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id });
});
after(async () => {
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [i, made]);
  await owner.query("DELETE FROM notice WHERE institution_id=$1 AND title LIKE $2", [i, `%${tag}%`]);
  await owner.query("DELETE FROM service_request WHERE institution_id=$1 AND description LIKE $2", [i, `%${tag}%`]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND title LIKE $2", [i, `%${tag}%`]);
  for (const table of ["class_session", "facility_booking"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND ${table === "class_session" ? "room_id" : "resource_id"}=$2`, [i, room]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND action='test.midnight'", [i]);
  await Promise.all([db.end(), owner.end()]);
});

test("PR-012: the audit log's dates are days in the college's time zone", async () => {
  const admin = as.get("admin")!, entity = randomUUID();
  // 02:00 on 20 December in India is still 19 December in UTC.
  await owner.query("INSERT INTO audit_event (institution_id,actor_id,action,entity_id,occurred_at) VALUES ($1,$2,'test.midnight',$3,'2025-12-20T02:00:00+05:30')", [i, admin.account, entity]);
  const found = async (from?: string, to?: string) => (await auditEvents(admin, { action: "test.midnight", actor: "", from, to, page: 1 }))!.rows.length;
  assert.deepEqual([await found("2025-12-20", "2025-12-20"), await found("2025-12-19", "2025-12-19"), await found("2025-12-20"), await found(undefined, "2025-12-19")], [1, 0, 1, 0]);
});

test("PR-013: room use counts approved bookings, and time that a class and its booking share only once", async () => {
  const principal = as.get("principal")!, faculty = as.get("faculty")!.account;
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, room, `Demand room ${tag}`]);
  const hours = async () => (await resourcePlanning(principal))!.rooms.find(r => r.name === `Demand room ${tag}`)?.hours;
  // Hours from now to hours from now.
  const book = (from: number, to: number, state: "approved" | "requested") => owner.query(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot,state,decided_by,reason)
    VALUES ($1,$2,$3,'Fictional',tstzrange(now()+make_interval(hours=>$4),now()+make_interval(hours=>$5),'[)'),$6,CASE WHEN $6='approved' THEN $3 END,CASE WHEN $6='approved' THEN 'Fictional' END)`,
  [i, room, faculty, from, to, state]);
  await book(24, 27, "approved");
  assert.equal(await hours(), 3);
  await book(48, 50, "requested");
  assert.equal(await hours(), 3, "a booking nobody approved yet is not demand");
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,x,x,$2,$3,$4,$5,tstzrange(now()+interval '26 hours',now()+interval '28 hours','[)'),'published',$4,now() FROM gen_random_uuid() x`, [i, f.offering, f.section, faculty, room]);
  assert.equal(await hours(), 4, "24 to 27 booked and 26 to 28 taught is four hours of use, not five");
});

test("PR-023: the HOD's room demand counts approved room bookings as other hours, without the time a class already holds", async () => {
  const hod = as.get("hod")!, faculty = as.get("faculty")!.account;
  // The room from PR-013: booked 24 to 27 (approved) and 48 to 50 (only asked for), taught by the HOD's department 26 to 28.
  const row = async (days = 7) => (await departmentResourceDemand(hod, days)).find(r => r.name === `Demand room ${tag}`)!;
  const { department_hours, other_hours, requested_hours, sessions } = await row();
  assert.deepEqual({ department_hours, other_hours, requested_hours, sessions }, { department_hours: 2, other_hours: 2, requested_hours: 2, sessions: 1 },
    "24 to 26 is the booking's own time; 26 to 27 is already counted as the class");
  // A booking that covers a whole class leaves two pieces and never counts the middle.
  await owner.query(`UPDATE facility_booking SET slot=tstzrange(now()+interval '25 hours',now()+interval '30 hours','[)') WHERE institution_id=$1 AND resource_id=$2 AND state='approved'`, [i, room]);
  assert.equal((await row()).other_hours, 3);
  // A cancelled class no longer holds the time, and another role sees nothing.
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,x,x,$2,$3,$4,$5,tstzrange(now()+interval '72 hours',now()+interval '73 hours','[)'),'published',$4,now() FROM gen_random_uuid() x`, [i, f.offering, f.section, faculty, room]);
  await owner.query("UPDATE class_session SET state='cancelled',change_reason='Fictional' WHERE institution_id=$1 AND room_id=$2 AND lower(slot)<now()+interval '30 hours'", [i, room]);
  assert.deepEqual([(await row()).department_hours, (await row()).other_hours], [1, 5]);
  assert.deepEqual(await departmentResourceDemand({ ...hod, role: "faculty" }, 7), []);
});

test("PR-014: request resolution says it covers every kind of request", async () => {
  const row = (await qualityIndicators(as.get("principal")!)).find(q => q.name.startsWith("Request resolution"))!;
  assert.doesNotMatch(row.limitation, /only/i);
  assert.match(row.limitation, /every kind of request/i);
});

test("PR-018: the notices page shows the newest, everything unread, own drafts and a linked notice, and says when there are older ones", async () => {
  const student = as.get("student")!, principal = as.get("principal")!, total = NOTICES_SHOWN + 10;
  // Dated ahead, so that notices other test files left behind are not the newest.
  for (let n = 1; n <= total; n++) made.push((await owner.query(`INSERT INTO notice (institution_id,author_id,author_role,title,body,published_at) VALUES ($1,$2,'principal',$3,'Fictional',now()+interval '1 day'-make_interval(mins=>$4)) RETURNING id`,
    [i, principal.account, notice(n), total - n])).rows[0].id);
  const oldest = made[0], second = made[1];
  // Only the oldest still has an alert the student has not opened.
  const { rows: [event] } = await owner.query("INSERT INTO audit_event (institution_id,actor_id,action,entity_id) VALUES ($1,$2,'test.midnight',$3) RETURNING id", [i, principal.account, oldest]);
  await owner.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,'notice',$4,'Fictional')", [i, student.account, event.id, oldest]);
  const ours = (page: Awaited<ReturnType<typeof noticePage>>) => page.records.filter(r => r.title.includes(tag)).map(r => r.title);
  const first = await noticePage(student, "all");
  assert.equal(first.older, true);
  assert.equal(ours(first).length, NOTICES_SHOWN + 1, "the newest, plus the one still unread");
  assert.ok(ours(first).includes(notice(1)) && !ours(first).includes(notice(2)));
  assert.ok(ours(await noticePage(student, "all", NOTICES_SHOWN, second)).includes(notice(2)), "a link to an old notice still opens it");
  await markNoticesRead(student);
  assert.ok(!ours(await noticePage(student, "all")).includes(notice(1)), "once read it is with the older ones");
  assert.equal(ours(await noticePage(student, "published", 3000)).length, total);
  assert.equal((await noticePage(student, "all", 3000)).older, false);
  // A draft is always there for its author, and a link shows nobody a notice they may not read.
  const draft = (await owner.query("INSERT INTO notice (institution_id,author_id,author_role,title,body) VALUES ($1,$2,'principal',$3,'Fictional') RETURNING id", [i, principal.account, `Draft ${tag}`])).rows[0].id;
  assert.ok(ours(await noticePage(principal, "all")).includes(`Draft ${tag}`));
  assert.deepEqual(ours(await noticePage(principal, "draft")), [`Draft ${tag}`]);
  assert.ok(!ours(await noticePage(student, "all", NOTICES_SHOWN, draft)).includes(`Draft ${tag}`));
});

test("PR-018: My work reads open requests and cases only, and every one of them", async () => {
  const admin = as.get("admin")!, student = as.get("student")!.account;
  await owner.query(`INSERT INTO service_request (institution_id,student_id,description,status,outcome,closed_at,handled_by) SELECT $1,$2,'Closed '||$3,'resolved','Fictional',now(),$4 FROM generate_series(1,5)`, [i, student, tag, admin.account]);
  await owner.query("INSERT INTO service_request (institution_id,student_id,description,created_at) VALUES ($1,$2,'Waiting '||$3,now()-interval '200 days')", [i, student, tag]);
  await owner.query("INSERT INTO case_record (institution_id,kind,subject_id,opened_by,title,body) SELECT $1,'facility',$2,$2,'Repair '||n||' '||$3,'Fictional' FROM generate_series(1,120) n", [i, student, tag]);
  const open = (await requests(admin, "all", { open: true })).filter(r => r.description.includes(tag));
  assert.deepEqual(open.map(r => r.description), [`Waiting ${tag}`]);
  assert.equal((await requests(admin, "all")).filter(r => r.description.includes(tag)).length, 6, "the requests page still lists closed ones");
  assert.equal((await cases(admin, "facility")).length, 100);
  const items = await myWork(admin, "x");
  assert.equal(items.filter(w => w.source === "Case" && w.title.includes(tag)).length, 120);
  assert.equal(items.filter(w => w.source === "Service request" && w.title.includes(tag)).length, 1);
});

test("PR-026: the requests page loads every open request and the newest closed ones, counts them all, and still opens an old link", async () => {
  const admin = as.get("admin")!, student = as.get("student")!, word = `Page ${tag}`, total = CLOSED_REQUESTS_SHOWN + 5;
  const before = (await requestPage(admin)).counts;
  // Closed ahead of now, so requests other test files closed are not the newest. Number 1 was closed longest ago.
  await owner.query(`INSERT INTO service_request (institution_id,student_id,description,status,outcome,closed_at,handled_by)
    SELECT $1,$2,$3||' '||n,CASE WHEN n%5=0 THEN 'declined' ELSE 'resolved' END,'Fictional',now()+interval '1 day'+make_interval(mins=>n),$4 FROM generate_series(1,$5) n`, [i, student.account, word, admin.account, total]);
  await owner.query("INSERT INTO service_request (institution_id,student_id,description,created_at) VALUES ($1,$2,$3||' waiting',now()-interval '300 days')", [i, student.account, word]);
  const old = (await owner.query("SELECT id FROM service_request WHERE institution_id=$1 AND description=$2", [i, `${word} 1`])).rows[0].id;
  const ours = (page: Awaited<ReturnType<typeof requestPage>>) => page.records.map(r => r.description).filter(d => d.startsWith(word));
  for (const who of [admin, student]) {
    const page = await requestPage(who);
    assert.equal(page.older, true);
    assert.equal(page.records.filter(r => r.status === "resolved" || r.status === "declined").length, CLOSED_REQUESTS_SHOWN);
    assert.ok(ours(page).includes(`${word} waiting`), "an open request is always there, however old");
    assert.ok(ours(page).includes(`${word} ${total}`) && !ours(page).includes(`${word} 1`), "the newest closed, not the oldest");
    const states = page.records.map(r => r.status === "submitted" || r.status === "in_progress");
    assert.ok(states.lastIndexOf(true) < states.indexOf(false), "open ones come first");
    assert.ok(ours(await requestPage(who, "all", CLOSED_REQUESTS_SHOWN, old)).includes(`${word} 1`), "a link to an old one still opens it");
    const all = await requestPage(who, "all", 3000);
    assert.deepEqual([ours(all).length, all.older], [total + 1, false]);
  }
  // The chart's own counts cover requests the page does not load.
  const { counts } = await requestPage(admin);
  assert.deepEqual([counts.submitted - before.submitted, counts.resolved - before.resolved, counts.declined - before.declined], [1, 20, 5]);
  assert.equal((await requestPage(admin, "unassigned")).records.every(r => r.status === "submitted" || r.status === "in_progress"), true);
  // Nobody else gets anything: another role, a role the person does not hold, another college, or a student with someone else's link.
  const tenant = as.get("tenant")!;
  for (const other of [as.get("faculty")!, { ...student, role: "admin" as const }, { ...as.get("outsider")! }, { ...tenant, role: "admin" as const }])
    assert.deepEqual(ours(await requestPage(other, "all", 3000, old)), []);
  assert.deepEqual((await requestPage({ ...student, role: "admin" })).counts, { submitted: 0, in_progress: 0, resolved: 0, declined: 0 });
  assert.match(readFileSync("app/requests/page.tsx", "utf8"), /requestPage\(current, view, show, selection\.item\)[\s\S]*Show older requests/);
});

test("PR-011: the notices page and the principal's board do not promise an alert at once", () => {
  const page = readFileSync("app/notices/page.tsx", "utf8"), board = readFileSync("app/leadership/boards.tsx", "utf8");
  assert.doesNotMatch(page, /is told in the app|tells the audience in the app|straight away/);
  // "Within a minute" is said only where alerts really go out right after a change (alertsRightAway); everywhere else, up to a day.
  for (const line of page.split("\n").filter(l => l.includes("within a minute"))) assert.match(line, /quick \?/);
  assert.match(page, /can take up to a day/);
  assert.doesNotMatch(board, /"Nothing has waited too long"/);
});

test("suspicion cleared: an AURA agent answer closes as soon as its owner leaves a course they were on when it was made", async () => {
  const student = as.get("student")!;
  const run = await runAgent(student, "opportunity-radar", {});
  assert.ok((await agentRun(student, run))!.preview, "open while the student is on every course");
  const { rows: [place] } = await owner.query("UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL AND offering_id=$3 RETURNING offering_id", [i, student.account, f.offering]);
  try {
    const later = (await agentRun(student, run))!;
    assert.deepEqual([later.preview, later.draft, later.expired], [null, null, true]);
  } finally { await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student' AND offering_id=$3", [i, student.account, place.offering_id]); }
});
