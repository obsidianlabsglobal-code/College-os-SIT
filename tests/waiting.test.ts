// covers: AD-018, AGFT-007, SL-011
// What one person asks and another person decides (lib/waiting.ts): every kind in the database is written down, and each one reaches the people who
// decide it: the alert, My work, the line on the home and the number on the menu.
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { notificationLink } from "../lib/notification-link";
import { changeAdoption } from "../lib/adoption";
import { markNotificationRead, notifications, roleKinds } from "../lib/automation";
import { decideClassChange, decideDutyChange, requestClassChange, requestDutyChange } from "../lib/class-change-requests";
import { db } from "../lib/db";
import { addDevelopmentRecord } from "../lib/faculty-records";
import { leaderHome, workLines } from "../lib/home-staff";
import { requests } from "../lib/connected";
import type { Scope } from "../lib/scope";
import { decideLeave, requestLeave, takeBackLeave } from "../lib/staff-leave";
import { requestNameCorrection } from "../lib/student-records";
import { stillWaiting, tellDeciders, waiting, waitingFor, waitingKinds } from "../lib/waiting";
import { myWork } from "../lib/work";
import { askDeletion, withdrawDeletion } from "../lib/your-data";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import { collegeMisses } from "./support/college-filter";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), one = (alias: string) => as.get(alias)!, i = f.institution, tag = randomUUID().slice(0, 8);
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
  first = (await owner.query<{ id: string }>("SELECT coalesce(max(id),0) AS id FROM audit_event")).rows[0].id;
});
// The next files read the same college's log, so this one leaves no lines in it.
after(async () => {
  for (const [table, column] of [["job", "event_id"], ["notification", "event_id"], ["audit_event", "id"]]) await owner.query(`DELETE FROM ${table} WHERE ${column}>$1`, [first]);
  await Promise.all([db.end(), owner.end()]);
});
let first = "0";

/** A state or an empty decider that waits, and why nobody else has to act on it here. */
const notWaiting: Record<string, string> = {
  "aura_agent_run": "the person's own draft, which only they confirm", "aura_ask_run": "the person's own question", "aura_task": "the person's own draft, which only they confirm",
  "aura_request": "the person's own draft, which only they confirm", "aura_approval": "written when the person decides", "aura_provider_statement": "the office's own monthly check", "aura_reconciliation_item": "the office's own monthly check",
  "class_change_proposal": "retired; copied into class_change_request (db/600)", "class_session": "a draft of the person who writes it", "exam_sitting": "a draft of the office", "exam_seating_plan": "a draft of the exam cell, checked before it is published on its own page",
  "certificate": "a draft of the office itself", "alumni_offer": "a draft of the office itself", "industry_challenge": "a draft of the office itself", "transport_disruption": "an event on the road, on the transport office's first screen",
  "library_import": "the desk's own file, looked at before it is saved", "roster_import": "the office's own file, looked at before it is saved", "import_reconciliation": "the office's own file", "improvement_action": "a task of its owner, not a request",
  "lab_maintenance": "a task of the lab, not a request", "service_activity": "open for students to join, nothing to decide", "incubation_event": "the history of incubation_application", "sport_department_review": "a note, not a request",
  "adoption_decision": "the office's own decisions; its owner reads them under App use in the college", "class_bus_delay_decision": "written when somebody decides", "club_community_affiliation": "recorded by the office itself",
  "club_event_endorsement": "written when somebody decides", "club_event_material": "drafts inside a club, read on the event's own page", "club_governance_record": "the history of club_proposal", "club_project_milestone": "a task of the project",
  "club_registration": "a seat at an event; the officer ticks who came", "credential_check": "a finished check", "delegated_decision": "written when somebody decides", "fee_review_rehearsal_approval": "a rehearsal", "fixture_participant": "recorded by the office itself",
  "graduate_outcome": "recorded by the office itself", "guardian_policy_decision": "recorded by the principal", "guided_response": "a student's own practice", "incident_response_policy": "recorded by the principal", "innovation_decision": "recorded by the person who measured",
  "opportunity_listing": "recorded by the office itself", "push_message": "the state of a phone alert", "research_feed_item": "suggestions a head may pick from, nothing was asked", "skill_passport_verification": "a finished check", "sport_external_opponent": "recorded by the office itself",
  "student_admission": "recorded by the office itself", "transport_bus_change": "a rider's own change, already made; the home tells the transport office", "transport_driver_check": "a finished check", "transport_fee_status": "recorded by the office itself",
  "transport_replacement": "a bus the transport office itself sends", "worker_heartbeat": "the background worker",
};
/** States of a table in the list that wait for the person who asked, or for nobody. */
const ownState: Record<string, string> = {
  "club_proposal.draft": "the founder's own", "club_event.draft": "the club's own", "grant_application.draft": "the applicant's own", "challenge_proposal.draft": "the student's own", "ip_disclosure.draft": "the inventor's own", "ip_disclosure.returned": "the inventor's own",
  "course_plan.draft": "the teacher's own", "incubation_milestone.open": "the founders' own", "club_member.invited": "in the list as club_invitation", "ragging_report.in_review": "in the list",
};

test("every kind of request in the database is in the list, or says why nobody waits for it", async () => {
  const words = /^(pending|submitted|requested|proposed|open|waiting|draft|asked|filed|under_review|in_review|pending_approval|awaiting_approval|awaiting_confirmation|with_principal|recommended|routed|invited|hod_review|principal_review|review|previewed)$/;
  const { rows: states } = await owner.query<{ table_name: string; states: string }>(`SELECT c.conrelid::regclass::text AS table_name,pg_get_constraintdef(c.oid) AS states FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
    WHERE c.contype='c' AND t.relkind='r' AND pg_get_constraintdef(c.oid) ~ '^CHECK \\(\\(([a-z_]*state|status) = ANY'`);
  const listed = (table: string, state: string) => waiting.some(w => w.table === table && (!w.states || w.states.includes(state)));
  const missing = states.flatMap(({ table_name, states: check }) => [...check.matchAll(/'([a-z_]+)'::text/g)].map(m => m[1]).filter(s => words.test(s))
    .filter(s => !notWaiting[table_name] && !ownState[`${table_name}.${s}`] && !listed(table_name, s)).map(s => `${table_name}.${s}`));
  assert.deepEqual(missing, [], "a new kind of request: add it to lib/waiting.ts, or say here why it waits for nobody");
  // Some kinds have no state, only an empty place for the person who decides.
  const { rows: places } = await owner.query<{ table_name: string }>(`SELECT DISTINCT table_name FROM information_schema.columns WHERE table_schema='public' AND is_nullable='YES'
    AND column_name ~ '^(decided|reviewed|approved|verified|answered|checked|accepted|confirmed)_(at|by)$' AND table_name NOT IN (SELECT table_name FROM information_schema.views WHERE table_schema='public') ORDER BY 1`);
  assert.deepEqual(places.map(p => p.table_name).filter(t => !notWaiting[t] && !waiting.some(w => w.table === t)), []);
  for (const table of Object.keys(notWaiting)) assert.ok(!waiting.some(w => w.table === table), `${table} is in both lists`);
});

test("each kind says who decides, and its alert starts with an event that the app really writes", () => {
  const source = globSync("lib/**/*.ts").filter(p => !p.endsWith("waiting.ts")).map(p => readFileSync(p, "utf8")).join("\n") + globSync("db/*.sql").map(p => readFileSync(p, "utf8")).join("\n");
  assert.equal(new Set(waiting.map(w => w.key)).size, waiting.length);
  for (const w of waiting) {
    assert.ok(w.on?.length ? !w.quiet : w.quiet, `${w.key} needs an event, or the reason why nobody is alerted here`);
    for (const event of w.on ?? []) {
      // Written out, or put together: `leave.${state}`, "transport.driver_leave_"+decision.
      const parts = event.split(/(?<=[._])/), starts = parts.map((_, n) => parts.slice(0, n + 1).join("")).filter(s => /[._]$/.test(s));
      assert.ok(["\"", "'", "`"].some(q => source.includes(q + event + q)) || starts.some(s => source.includes("`" + s + "${")), `nothing writes ${event}`);
    }
  }
});

test("every query of the list runs, for every role and every event", async () => {
  for (const alias of ["student", "faculty", "hod", "admin", "principal"]) assert.ok(Array.isArray(await waitingFor(i, one(alias).account, one(alias).role)));
  for (const role of ["transport", "driver"] as const) assert.deepEqual(await waitingFor(i, one("admin").account, role), []);
  for (const w of waiting) for (const event of w.on ?? []) await tellDeciders(db, i, one("admin").account, randomUUID(), event);
});

const inbox = async (who: Scope, kind: string) => (await notifications(who)).filter(n => n.kind === `decide_${kind}`);
const work = async (who: Scope, source: string) => (await myWork(who, "q")).filter(w => w.source === source);

test("a teacher's request to move a class reaches the office everywhere, and leaves again when it is decided", async () => {
  const [teacher, office] = [one("faculty"), one("admin")], room = randomUUID(), session = randomUUID();
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block')", [i, room, `Room ${tag}`]);
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(d+interval '6 hours',d+interval '7 hours'),'published',$4,now()
    FROM offering o,(SELECT date_trunc('day',now() AT TIME ZONE 'Asia/Kolkata')+interval '9 days' AS l) x,LATERAL (SELECT l AT TIME ZONE 'Asia/Kolkata' AS d) y WHERE o.institution_id=$1 AND o.id=$3`, [i, session, f.offering, teacher.account, room]);
  const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 9 * 86_400_000));
  const id = await requestClassChange(teacher, { session, start: `${day}T20:00`, end: `${day}T21:00`, reason: `Fictional ${tag}` });
  const [alert, ...more] = await inbox(office, "class_change");
  assert.ok(alert && !more.length, "one alert, at once, with no worker");
  assert.match(alert.title, /^A teacher asks to move a class: /);
  assert.equal(notificationLink(alert, "role=admin"), `/timetable?role=admin&change=${id}#class-changes`, "it opens this request");
  const [item] = await work(office, "Class change");
  assert.ok(item && item.href.includes(id) && item.detail.includes("Riya Rao"));
  assert.ok((await waitingFor(i, office.account, "admin")).some(w => w.key === "class_change" && w.id === id), "it is in the number on the menu");
  const home = (await leaderHome(office))!, lines = [home.main.title, ...home.items.map(x => x.what)];
  assert.ok(lines.some(l => l.startsWith("Class change")) || home.more, "and on the home, or behind the line that counts the rest");
  assert.ok(workLines([item]).some(l => l.what.startsWith("Class change: ")));
  for (const alias of ["faculty", "hod", "principal", "student"]) assert.deepEqual(await inbox(one(alias), "class_change"), [], `${alias} does not decide it`);
  await decideClassChange(office, { request: id, decision: "rejected", reason: "Fictional reason" });
  assert.deepEqual([(await inbox(office, "class_change")).length, (await work(office, "Class change")).length], [0, 0], "decided: nothing asks any more");
  await owner.query("DELETE FROM class_change_request WHERE institution_id=$1 AND id=$2", [i, id]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, session]);
});

test("an exam duty request reaches the exam cell, a delegate too, and never the person who asked", async () => {
  const [teacher, other, office] = [one("faculty"), one("replacement"), one("admin")], room = randomUUID(), sitting = randomUUID(), lent = randomUUID();
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block')", [i, room, `Hall ${tag}`]);
  await owner.query(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,title,kind,slot,room_id,invigilator_id,state,created_by,published_at)
    SELECT $1,$2,o.id,o.section_id,$4,'internal',tstzrange(now()+interval '40 days',now()+interval '40 days 1 hour'),$5,$6,'published',$7,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$3`,
  [i, sitting, f.offering, `Test ${tag}`, room, teacher.account, office.account]);
  for (const who of [teacher, other]) await owner.query("INSERT INTO delegation (institution_id,id,duty,delegate_id,reason,granted_by,starts_at,expires_at) VALUES ($1,$2,'exam_cell',$3,'Fictional',$4,now()-interval '1 hour',now()+interval '1 day')",
    [i, who === teacher ? lent : randomUUID(), who.account, office.account]);
  const id = await requestDutyChange(teacher, { sitting, swap: other.account, reason: "Fictional" });
  assert.equal((await inbox(office, "exam_duty")).length, 1);
  assert.equal((await inbox(other, "exam_duty")).length, 1, "the exam cell's delegate decides it as well");
  assert.deepEqual([(await inbox(teacher, "exam_duty")).length, (await work(teacher, "Exam duty")).length], [0, 0], "nobody decides their own");
  await decideDutyChange(office, { request: id, decision: "rejected", reason: "Fictional" });
  assert.equal((await inbox(other, "exam_duty")).length, 0);
  await owner.query("DELETE FROM exam_duty_request WHERE institution_id=$1 AND id=$2", [i, id]);
  await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=$2", [i, sitting]);
  await owner.query("DELETE FROM delegation WHERE institution_id=$1 AND reason='Fictional' AND duty='exam_cell'", [i]);
});

test("leave goes to the department head, then on to the principal, each told when it is their turn", async () => {
  const [teacher, head, principal] = [one("faculty"), one("hod"), one("principal")];
  const ask = (from: number, to: number) => requestLeave(teacher, { kind: "Casual leave", from: iso(from), to: iso(to), halfDay: false, reason: `Fictional ${tag}` });
  const iso = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const long = await ask(300, 306);
  assert.equal(notificationLink((await inbox(head, "leave"))[0], "q"), `/leave?q#item-${long}`);
  assert.equal((await inbox(principal, "leave")).length, 0);
  await decideLeave(head, { leave: long, decision: "approve" });
  assert.deepEqual([(await inbox(head, "leave")).length, (await inbox(principal, "leave")).length, (await work(principal, "Leave")).length], [0, 1, 1]);
  await decideLeave(principal, { leave: long, decision: "decline", note: "Fictional" });
  const short = await ask(320, 320);
  assert.equal((await inbox(head, "leave")).length, 1);
  await takeBackLeave(teacher, { leave: short });
  assert.equal((await inbox(head, "leave")).length, 0, "taken back: nobody is asked any more");
  await owner.query("DELETE FROM staff_leave WHERE institution_id=$1 AND reason=$2", [i, `Fictional ${tag}`]);
});

test("a name correction, a deletion request, a development record and a call for help reach the people who answer them", async () => {
  const [office, principal, head, teacher, student] = [one("admin"), one("principal"), one("hod"), one("faculty"), one("student")];
  const name = await requestNameCorrection(office, { account: student.account, name: "Asha Fictional Sen", reason: "Fictional" });
  assert.equal((await inbox(principal, "name")).length, 1);
  assert.equal((await inbox(office, "name")).length, 0, "somebody else decides it");
  const deletion = await askDeletion(student, { what: "everything" });
  assert.equal(notificationLink((await inbox(office, "deletion"))[0], "q"), `/admin/privacy?q#item-${deletion}`);
  assert.equal((await work(office, "Data deletion")).length, 1);
  await withdrawDeletion(student, deletion);
  assert.equal((await inbox(office, "deletion")).length, 0);
  const { rows: [department] } = await owner.query<{ id: string }>("SELECT department_id AS id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL LIMIT 1", [i, head.account]);
  const record = await addDevelopmentRecord(teacher, { department: department.id, title: `Course ${tag}`, completed: "2026-01-05", hours: 4, evidence: "Fictional certificate" });
  assert.equal((await inbox(head, "development"))[0]?.entity_id, record);
  await changeAdoption(teacher, { operation: "request", body: `Help ${tag}` });
  assert.equal((await inbox(office, "support")).length, 1);
  // Reading an alert keeps the item: it goes when it is decided.
  await markNotificationRead(office, (await inbox(office, "support"))[0].id);
  assert.equal((await work(office, "Help for staff")).length, 1);
  await owner.query("DELETE FROM name_correction WHERE institution_id=$1 AND id=$2", [i, name]);
  await owner.query("DELETE FROM deletion_request WHERE institution_id=$1 AND id=$2", [i, deletion]);
  await owner.query("DELETE FROM development_record WHERE institution_id=$1 AND id=$2", [i, record]);
  await owner.query("DELETE FROM staff_support_request WHERE institution_id=$1 AND body=$2", [i, `Help ${tag}`]);
});

test("every read of the list stays in the person's own college", async () => {
  const { rows } = await owner.query<{ relname: string }>(`SELECT DISTINCT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='institution_id' AND NOT a.attisdropped
    WHERE c.relkind IN ('r','p','v','m') AND c.relnamespace='public'::regnamespace`);
  const owned = new Set([...rows.map(r => r.relname), "institution"]), texts: string[] = [], query = db.query;
  db.query = ((text: string, values: unknown[]) => { texts.push(text); return (query as (t: string, v: unknown[]) => unknown).call(db, text, values); }) as typeof db.query;
  try {
    for (const alias of ["admin", "principal", "hod", "faculty", "driver"]) if (as.has(alias)) {
      const who = one(alias);
      await waitingFor(who.institution, who.account, who.role);
      await stillWaiting(who, waiting.filter(w => w.roles.includes(who.role)).map(w => ({ kind: `decide_${w.key}`, entity_id: randomUUID(), place: null })));
    }
  } finally { db.query = query; }
  assert.ok(texts.length >= 8, `${texts.length} texts were read`);
  assert.deepEqual(texts.flatMap(text => collegeMisses(text, owned).map(m => `${m.table} ${m.alias}`)), []);
});

test("alerts open the thing itself, and a role gets only the kinds it decides", async () => {
  const id = randomUUID(), place = randomUUID(), at = (kind: string, query = "role=admin", p: string | null = place) => notificationLink({ kind, entity_id: id, place: p }, query);
  for (const kind of [...new Set([...Object.values(roleKinds).flat(), "notice", "exam_seat", "record_watch"])].filter(k => !["escalation", "bus", "fee", "attendance_digest"].includes(k)))
    assert.ok(at(kind).includes(id) || at(kind).includes(place), `${kind} opens a list: ${at(kind)}`);
  assert.equal(at("exam_seat", "role=student"), `/exams?role=student#exam-${place}`);
  assert.equal(at("exam_seat", "role=faculty"), `/exams/seating/${id}/rooms/${place}?role=faculty`);
  assert.equal(at("request"), `/requests?role=admin&view=all&item=${id}`);
  assert.ok(waitingKinds("admin").includes("decide_class_change") && !waitingKinds("faculty").includes("decide_class_change"));
  assert.ok((await requests(one("admin"), "all", { open: true })).length >= 0);
});
