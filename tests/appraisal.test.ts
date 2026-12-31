// covers: FC-025
// A teacher's yearly appraisal (lib/appraisal.ts): off until the principal turns it on, read by three people only, never by the office, and what was sent stays as it was.
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { Pool } from "pg";
import { academicYears, appraisalList, appraisalSwitch, asOn, decideAppraisal, factsMark, myAppraisal, myYears, OFF, openAppraisal, saveAppraisal, switchAppraisal, takeBackAppraisal, usualYear, whoOpenedAppraisal, yearOf,
  type YearReader } from "../lib/appraisal";
import { notifications } from "../lib/automation";
import { dataCopy } from "../lib/data-copy";
import { db } from "../lib/db";
import { notificationLink } from "../lib/notification-link";
import { accessFilter, accessLog } from "../lib/record-access";
import { auditEvents, parseAuditFilter } from "../lib/reporting";
import type { Role, Scope } from "../lib/scope";
import type { YearFact } from "../lib/teaching-year";
import { myWork } from "../lib/work";
import { workspaceMenu } from "../lib/workspace-menu";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), tag = randomUUID().slice(0, 8), made: string[] = [];
const as = new Map<string, Scope>(), one = (alias: string) => as.get(alias)!;
let first = "0", year = 0, today = "";

/** Stands in for the records: what the college holds can be changed between two steps. */
let papers = 2;
const read: YearReader = async (scope, teacher, y) => {
  const fact = (key: YearFact["key"], label: string, count: number): YearFact => ({ key, label, value: String(count), count, basis: "Made up.", href: "/growth?x=1", items: [{ title: `Hidden ${key}`, detail: "" }] });
  return scope.account === teacher ? { teacher, year: y, facts: [fact("attendance", "Student attendance", 81), fact("papers", "Papers and books", papers), fact("projects", "Research projects", 1)] } : null;
};
const seen = async (who: Scope, y = year) => factsMark((await read(who, who.account, y))!.facts);
const page = (over: Record<string, unknown> = {}) => ({ year, revision: 0, send: false, seen: "", words: { teaching: "Taught circuits.", research: "", service: "" }, notes: {}, results: {}, targets: [], ...over });
const send = async (who = one("faculty"), over: Record<string, unknown> = {}) => { const y = (over.year as number) ?? year; const was = (await myAppraisal(who, y, read))!;
  return saveAppraisal(who, page({ revision: was.revision, targets: was.targets, send: true, seen: await seen(who, y), ...over }), read); };
const row = async (who = one("faculty"), y = year) => (await owner.query("SELECT * FROM teacher_year WHERE institution_id=$1 AND teacher_id=$2 AND year=$3", [who.institution, who.account, y])).rows[0];
const on = (who = one("principal")) => appraisalSwitch(who).then(s => switchAppraisal(who, { on: true, revision: s!.revision }));
const refused = /out of date|can do this|has not started|Nobody signs|Refresh|already|reads it first/;

async function add(alias: string, posts: [Role, string | null][], teaches: string[] = [], institution: string = f.institution) {
  const id = `appraisal-${alias}-${tag}`;
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,$2,$3,true)`, [id, `Made ${alias} ${tag}`, `${id}@nexus.example.invalid`]);
  for (const [role, department] of posts) await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,$3,$4)", [institution, id, role, department]);
  for (const offering of teaches) await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [institution, offering, id]);
  made.push(id);
  as.set(alias, { institution, account: id, role: posts[0][0] });
}
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) as.set(alias, { account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  await add("hod2", [["hod", f.otherDepartment]]);
  await add("lead", [["faculty", null], ["hod", f.department]], [f.offering]);
  await add("alone", [["faculty", null]]);
  await add("ruler", [["faculty", null], ["principal", null]], [f.offering]);
  await add("rivalhod", [["hod", f.department]], [], f.otherInstitution);
  await add("rivalprincipal", [["principal", null]], [], f.otherInstitution);
  await add("rivalteacher", [["faculty", null]], [f.offering], f.otherInstitution);
  first = (await owner.query("SELECT coalesce(max(id),0) AS id FROM audit_event")).rows[0].id;
  ({ today, current: year } = await academicYears(f.institution));
});
const clean = async () => {
  await owner.query("DELETE FROM teacher_year"); await owner.query("DELETE FROM teacher_year_setting"); await owner.query("DELETE FROM record_access WHERE what='appraisal'");
  for (const [table, column] of [["job", "event_id"], ["notification", "event_id"], ["audit_event", "id"]]) await owner.query(`DELETE FROM ${table} WHERE ${column}>$1`, [first]);
};
beforeEach(async () => { papers = 2; await clean(); });
after(async () => {
  await clean();
  for (const [table, column] of [["roster", "account_id"], ["membership", "account_id"], ['"user"', "id"]]) await owner.query(`DELETE FROM ${table} WHERE ${column}=ANY($1)`, [made]);
  await Promise.all([db.end(), owner.end()]);
});

test("off means off: nothing can be written, sent, taken back, decided or read, before it is turned on and after it is turned off again", async () => {
  const teacher = one("faculty"), head = one("hod"), principal = one("principal"), some = { appraisal: randomUUID(), revision: 1 };
  assert.deepEqual({ ...(await appraisalSwitch(teacher))! }, { on: false, revision: 0, changedAt: null, by: null });
  const closed = async (id: { appraisal: string; revision: number }) => {
    await assert.rejects(saveAppraisal(teacher, page(), read), { message: OFF });
    await assert.rejects(saveAppraisal(teacher, page({ send: true }), read), { message: OFF });
    await assert.rejects(takeBackAppraisal(teacher, id), { message: OFF });
    for (const who of [head, principal]) for (const decision of ["approve", "return"]) await assert.rejects(decideAppraisal(who, { ...id, decision, comment: "x" }), { message: OFF });
    assert.equal(await myAppraisal(teacher, year, read), null); assert.deepEqual(await myYears(teacher), []); assert.deepEqual(await whoOpenedAppraisal(teacher), []);
    for (const who of [teacher, head, principal]) assert.equal(await openAppraisal(who, id.appraisal), null);
    for (const who of [head, principal]) assert.equal(await appraisalList(who, year), null);
  };
  await closed(some);
  assert.equal(await row(), undefined);
  await on(); await send();
  const sent = await row(), id = { appraisal: sent.id as string, revision: sent.revision as number };
  assert.equal((await myWork(head, "q")).filter(w => w.source === "Appraisals").length, 1);
  await switchAppraisal(principal, { on: false, revision: 1 });
  await closed(id);
  assert.deepEqual(await row(), sent, "nothing is deleted or changed");
  assert.equal((await myWork(head, "q")).filter(w => w.source === "Appraisals").length, 0, "and nothing waits");
  await on();
  assert.ok(await openAppraisal(head, id.appraisal), "turned on again, it is there");
});

test("only the principal turns it on, for their own college; a second press changes nothing and an old page is refused", async () => {
  for (const alias of ["faculty", "hod", "admin", "student", "hod2", "lead"]) await assert.rejects(switchAppraisal(one(alias), { on: true, revision: 0 }), /Only the principal/, alias);
  await assert.rejects(switchAppraisal({ ...one("admin"), role: "principal" }, { on: true, revision: 0 }), refused, "a role they do not have");
  await assert.rejects(switchAppraisal({ ...one("rivalprincipal"), institution: f.institution }, { on: true, revision: 0 }), refused);
  await switchAppraisal(one("rivalprincipal"), { on: true, revision: 0 });
  assert.equal((await appraisalSwitch(one("faculty")))!.on, false, "another college's switch is theirs");
  await Promise.all([1, 2].map(() => switchAppraisal(one("principal"), { on: true, revision: 0 })));
  assert.equal((await appraisalSwitch(one("faculty")))!.revision, 1);
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND action='appraisal.switched_on'", [f.institution])).rowCount, 1);
  await switchAppraisal(one("principal"), { on: false, revision: 1 });
  await assert.rejects(switchAppraisal(one("principal"), { on: true, revision: 0 }), refused, "the page from before");
});

test("the office cannot read, write or switch it, and does not see it in its lists, searches, logs or copies", async () => {
  const admin = one("admin"), teacher = one("faculty");
  await on(); await send();
  const { id, revision } = await row();
  await openAppraisal(one("hod"), id);
  assert.equal(await appraisalSwitch(admin), null, "not even whether it is on");
  await assert.rejects(saveAppraisal(admin, page(), read), refused); await assert.rejects(takeBackAppraisal(admin, { appraisal: id, revision }), refused);
  await assert.rejects(decideAppraisal(admin, { appraisal: id, revision, decision: "approve" }), refused); await assert.rejects(switchAppraisal(admin, { on: false, revision: 1 }), refused);
  assert.equal(await openAppraisal(admin, id), null); assert.equal(await appraisalList(admin, year), null); assert.equal(await yearOf(admin, id), null); assert.equal(await myAppraisal(admin, year, read), null);
  for (const role of ["faculty", "hod", "principal"] as const) { const posing = { ...admin, role }; assert.equal(await openAppraisal(posing, id), null, role); assert.equal(await appraisalSwitch(posing), null, role); }
  const { rows: written } = await owner.query("SELECT action FROM audit_event WHERE id>$1 AND action LIKE 'appraisal.%'", [first]);
  assert.ok(written.length >= 2, "the steps are written down");
  assert.equal((await auditEvents(admin, parseAuditFilter({}).data!))!.rows.filter(e => e.action.startsWith("appraisal")).length, 0);
  assert.equal((await auditEvents(admin, parseAuditFilter({ action: "appraisal." }).data!))!.rows.length, 0);
  assert.equal((await owner.query("SELECT 1 FROM record_access WHERE what='appraisal' AND NOT alone")).rowCount, 1, "and never counts for the office's alert");
  assert.equal((await accessLog(admin, accessFilter({})))!.rows.filter(r => r.what === "appraisal").length, 0);
  assert.equal((await notifications(admin)).filter(n => /apprais/i.test(n.title)).length, 0); assert.equal((await myWork(admin, "q")).filter(w => /apprais/i.test(w.source)).length, 0);
  assert.doesNotMatch(JSON.stringify(workspaceMenu("admin", "q")), /apprais/i);
  assert.match(JSON.stringify(await dataCopy(teacher)), /Your yearly appraisals[\s\S]*Taught circuits/, "the teacher's own copy has it");
  assert.doesNotMatch(JSON.stringify(await dataCopy(admin)), /apprais/i);
});

test("the teacher, the head of a department they teach in and the principal read it, once it is sent; nobody else does, and every opening is written down", async () => {
  await on();
  const teacher = one("faculty");
  assert.equal(await saveAppraisal(teacher, page({ words: { teaching: "Half a thought", research: "", service: "" } }), read), "saved");
  const draft = await row();
  for (const alias of ["hod", "principal"]) { assert.equal(await openAppraisal(one(alias), draft.id), null, "a draft is the teacher's alone");
    const line = (await appraisalList(one(alias), year))!.find(t => t.teacherId === teacher.account)!; assert.deepEqual([line.id, line.step, line.targets], [null, "none", []]); }
  assert.equal(await send(teacher), "sent");
  for (const alias of ["faculty", "hod", "principal", "lead"]) assert.equal((await openAppraisal(one(alias === "lead" ? "hod" : alias), draft.id))?.words.teaching, "Taught circuits.", alias);
  assert.ok(await openAppraisal({ ...one("lead"), role: "hod" }, draft.id), "a second head of the same department");
  for (const alias of ["replacement", "student", "hod2", "outsider", "lead", "alone", "rivalhod", "rivalprincipal", "rivalteacher", "tenant"]) {
    assert.equal(await openAppraisal(one(alias), draft.id), null, alias);
    assert.equal(await openAppraisal({ ...one(alias), institution: f.institution }, draft.id), null, `${alias} in this college`);
    await assert.rejects(decideAppraisal(one(alias), { appraisal: draft.id, revision: 2, decision: "approve" }), refused, alias);
  }
  assert.equal((await appraisalList(one("hod2"), year))!.some(t => t.teacherId === teacher.account), false, "a head of another department does not see the name");
  assert.deepEqual((await owner.query("SELECT DISTINCT reader_id FROM record_access WHERE what='appraisal' AND subject_id=$1", [teacher.account])).rows.map(r => r.reader_id).sort(), [one("hod").account, one("principal").account, one("lead").account].sort());
  assert.equal((await whoOpenedAppraisal(teacher)).length, 3);
  assert.deepEqual(await whoOpenedAppraisal(one("alone")), []);
  // A head whose post ended reads nothing any more.
  await owner.query("UPDATE membership SET ended_at=now() WHERE account_id=$1 AND role='hod'", [one("lead").account]);
  try { assert.equal(await openAppraisal({ ...one("lead"), role: "hod" }, draft.id), null); } finally { await owner.query("UPDATE membership SET ended_at=NULL WHERE account_id=$1 AND role='hod'", [one("lead").account]); }
});

test("from draft to accepted: each step once, in order, with an alert that says no more than the step", async () => {
  await on();
  const teacher = one("faculty"), head = one("hod"), principal = one("principal"), mine = async (who: Scope) => (await notifications(who)).filter(n => /apprais/i.test(`${n.kind} ${n.title}`));
  await send(teacher, { words: { teaching: "Secret words", research: "", service: "" }, notes: { papers: { text: "Secret note", wrong: true } } });
  const { id } = await row(), step = { appraisal: id as string, decision: "approve" as const };
  assert.deepEqual((await mine(head)).map(n => n.title), ["Appraisal to read: Riya Rao"]);
  assert.equal(notificationLink((await mine(head))[0], "q"), `/appraisal?q&open=${id}`);
  await assert.rejects(decideAppraisal(principal, { ...step, revision: 1 }), /reads it first/);
  await assert.rejects(decideAppraisal(head, { ...step, revision: 1, decision: "return", comment: " " }), /Say what should change/);
  // Two presses at once and a third later: one decision, one line, one alert.
  const both = await Promise.all([1, 2].map(() => decideAppraisal(head, { ...step, revision: 1 })));
  assert.deepEqual(both.map(b => b.state), ["with_principal", "with_principal"]);
  assert.equal((await decideAppraisal(head, { ...step, revision: 1 })).state, "with_principal");
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE entity_id=$1 AND action='appraisal.approved'", [id])).rowCount, 1);
  await assert.rejects(decideAppraisal(head, { ...step, revision: 2, decision: "return", comment: "Too late" }), refused);
  await assert.rejects(takeBackAppraisal(teacher, { appraisal: id, revision: 2 }), /already been approved/);
  await assert.rejects(decideAppraisal(principal, { ...step, revision: 1 }), refused, "a page from before the head's step");
  assert.equal((await decideAppraisal(principal, { ...step, revision: 2 })).state, "accepted");
  assert.equal((await decideAppraisal(principal, { ...step, revision: 2 })).state, "accepted", "the same press again");
  await assert.rejects(decideAppraisal(principal, { ...step, revision: 3, decision: "return", comment: "x" }), refused);
  await assert.rejects(saveAppraisal(teacher, page({ revision: 3 }), read), /already sent/);
  const told = await mine(teacher);
  assert.deepEqual(told.map(n => n.title).sort(), ["The principal accepted your appraisal.", "Your head of department approved your appraisal. It is with the principal now."]);
  assert.equal(notificationLink(told[0], "q"), `/appraisal?q&open=${id}`); assert.equal(await yearOf(teacher, id), year); assert.equal(await yearOf(one("alone"), id), null);
  const { rows } = await owner.query("SELECT title FROM notification WHERE event_id>$1", [first]);
  assert.doesNotMatch(JSON.stringify(rows), /Secret/); assert.doesNotMatch(JSON.stringify((await owner.query("SELECT * FROM audit_event WHERE id>$1", [first])).rows), /Secret/);
  assert.equal((await mine(principal)).length, 0, "decided, so it no longer waits");
});

test("sent back: the teacher reads the comment, changes it and sends it again through both", async () => {
  await on();
  const teacher = one("faculty"), { id } = (await send(), await row());
  assert.equal((await decideAppraisal(one("hod"), { appraisal: id, revision: 1, decision: "return", comment: "Name the papers" })).state, "draft");
  assert.equal((await decideAppraisal(one("hod"), { appraisal: id, revision: 1, decision: "return", comment: "Name the papers" })).state, "draft", "the same press again");
  const back = (await myAppraisal(teacher, year, read))!;
  assert.deepEqual([back.state, back.returned?.comment, back.returned?.name], ["draft", "Name the papers", "Dev Iyer"]);
  assert.equal((await appraisalList(one("hod"), year))!.find(t => t.teacherId === teacher.account)!.step, "returned");
  assert.equal(await openAppraisal(one("hod"), id), null);
  await send();
  await decideAppraisal(one("hod"), { appraisal: id, revision: 3, decision: "approve" });
  await decideAppraisal(one("principal"), { appraisal: id, revision: 4, decision: "return", comment: "And the dates" });
  await send();
  assert.equal((await row()).state, "sent", "the head reads the changed page again");
});

test("nobody signs their own: a head's goes straight to the principal, and so does one with no head to read it", async () => {
  await on();
  const lead = one("lead"), leadHod: Scope = { ...lead, role: "hod" };
  assert.equal((await myAppraisal(lead, year, read))!.goesTo, "principal");
  assert.equal(await send(lead), "sent_principal");
  const own = await row(lead);
  assert.deepEqual([own.state, own.head_by], ["with_principal", null]);
  await assert.rejects(decideAppraisal(leadHod, { appraisal: own.id, revision: 1, decision: "approve" }), /Nobody signs/);
  await assert.rejects(decideAppraisal(one("hod"), { appraisal: own.id, revision: 1, decision: "approve" }), refused, "nor does a colleague at this step");
  assert.equal(await openAppraisal(leadHod, own.id), null, "their own is theirs as a teacher"); assert.ok(!(await appraisalList(leadHod, year))!.some(t => t.teacherId === lead.account));
  assert.equal(await takeBackAppraisal(lead, { appraisal: own.id, revision: 1 }), year, "until the principal has read it");
  assert.equal(await send(one("alone")), "sent_principal");
  // The principal who teaches: the head reads it, and another principal has to close it.
  const ruler = one("ruler"), rulerPrincipal: Scope = { ...ruler, role: "principal" };
  await send(ruler); const theirs = await row(ruler);
  await decideAppraisal(one("hod"), { appraisal: theirs.id, revision: 1, decision: "approve" });
  await assert.rejects(decideAppraisal(rulerPrincipal, { appraisal: theirs.id, revision: 2, decision: "approve" }), /Nobody signs/);
  assert.equal((await myWork(rulerPrincipal, "q")).filter(w => w.source === "Appraisals" && w.title.includes("ruler")).length, 0);
  assert.equal((await decideAppraisal(one("principal"), { appraisal: theirs.id, revision: 2, decision: "approve" })).state, "accepted");
  // The only principal cannot send their own: a head's approval would leave it with nobody.
  const others = "UPDATE membership SET ended_at=$3 WHERE institution_id=$1 AND role='principal' AND account_id<>$2 AND (ended_at IS NULL)=($3::timestamptz IS NOT NULL)";
  await clean(); await on();
  await owner.query(others, [f.institution, ruler.account, new Date()]);
  try { await assert.rejects(send(ruler), /only principal/); } finally { await owner.query(others, [f.institution, ruler.account, null]); }
  // The teacher leaves the department after sending: no head can read it any more, so the principal answers in their place, and not before.
  const teacher = one("faculty"); await send(teacher); const left = await row(teacher), answer = { appraisal: left.id, revision: 1, decision: "approve" };
  await assert.rejects(decideAppraisal(one("principal"), answer), /reads it first/);
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL", [f.institution, teacher.account]);
  try {
    await assert.rejects(decideAppraisal(one("hod"), answer), refused);
    assert.deepEqual((await openAppraisal(one("principal"), left.id))!.withWhom, []);
    assert.equal((await decideAppraisal(one("principal"), answer)).state, "accepted");
    assert.equal((await decideAppraisal(one("principal"), answer)).state, "accepted", "pressed twice");
  } finally { await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [f.institution, teacher.account]); }
  // The table refuses it too, whatever the app does.
  await assert.rejects(owner.query("UPDATE teacher_year SET principal_by=teacher_id WHERE id=$1", [left.id]), /check constraint/);
});

test("what was sent does not move when the records do, and only the numbers the teacher saw can be sent", async () => {
  await on();
  const teacher = one("faculty"), mark = await seen(teacher);
  papers = 5;
  await assert.rejects(saveAppraisal(teacher, page({ send: true, seen: mark }), read), /numbers changed/);
  assert.equal(await row(), undefined, "nothing half done");
  await send();
  papers = 9;
  const value = (a: Awaited<ReturnType<typeof openAppraisal>>) => a!.facts.find(x => x.key === "papers")!.count, { id, as_on } = await row();
  for (const who of [teacher, one("hod"), one("principal")]) assert.equal(value(await openAppraisal(who, id)), 5);
  assert.equal(value(await myAppraisal(teacher, year, read)), 5, "on the teacher's own page too");
  assert.equal((await openAppraisal(teacher, id))!.asOn, asOn(year, today)); assert.ok(as_on);
  // A project's title may belong to its department only; its number stays, its title does not travel.
  const kept = (await openAppraisal(one("principal"), id))!.facts; assert.doesNotMatch(JSON.stringify(kept), /Hidden projects/); assert.match(JSON.stringify(kept), /Hidden papers/); assert.ok(kept.every(x => x.href === null));
  await takeBackAppraisal(teacher, { appraisal: id, revision: 1 });
  assert.equal(value(await myAppraisal(teacher, year, read)), 9, "taken back, it is live again");
  assert.equal(asOn(2025, "2026-07-10"), "2026-05-31"); assert.equal(asOn(2025, "2026-05-02"), "2026-05-02");
  assert.deepEqual([usualYear({ today: "2026-07-10", current: 2026 }), usualYear({ today: "2026-12-10", current: 2026 }), usualYear({ today: "2027-04-10", current: 2026 })], [2025, 2026, 2026]);
});

test("a double press saves, sends and takes back once; an old page is refused and loses nothing that was saved", async () => {
  await on();
  const teacher = one("faculty"), target = { id: randomUUID(), kind: "papers", title: "One paper", number: 1, year: year + 1 };
  assert.deepEqual(await Promise.all([1, 2].map(() => saveAppraisal(teacher, page({ targets: [target] }), read))), ["saved", "saved"]);
  assert.equal((await row()).revision, 1);
  await assert.rejects(saveAppraisal(teacher, page({ words: { teaching: "From an old tab", research: "", service: "" } }), read), /another window/);
  assert.equal((await row()).words.teaching, "Taught circuits.");
  const last = page({ revision: 1, targets: [target], send: true, seen: await seen(teacher) });
  assert.deepEqual(await Promise.all([1, 2].map(() => saveAppraisal(teacher, last, read))), ["sent", "sent"]);
  const { id, revision } = await row();
  assert.equal(revision, 2); assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE entity_id=$1 AND action='appraisal.sent'", [id])).rowCount, 1);
  await assert.rejects(saveAppraisal(teacher, page({ revision: 2 }), read), /already sent/);
  await assert.rejects(takeBackAppraisal(one("replacement"), { appraisal: id, revision: 2 }), refused);
  assert.deepEqual(await Promise.all([1, 2].map(() => takeBackAppraisal(teacher, { appraisal: id, revision: 2 }))), [year, year]);
  assert.equal((await row()).revision, 3);
  // The head still has the page open that was taken back, changed and sent again.
  await send(teacher, { words: { teaching: "Changed", research: "", service: "" } });
  await assert.rejects(decideAppraisal(one("hod"), { appraisal: id, revision: 2, decision: "approve" }), refused);
});

test("the second year: earlier targets come back with what became of them, those still ahead are filled in, and the list compares them", async () => {
  await on();
  const teacher = one("faculty"), next = { id: randomUUID(), kind: "papers", title: "Two papers", number: 2, year }, later = { id: randomUUID(), kind: "hours", title: "Course on drives", number: 40, year: year + 1 };
  assert.equal(await send(teacher, { year: year - 1, targets: [next, later] }), "sent");
  const list = async (alias: string) => (await appraisalList(one(alias), year))!.find(t => t.teacherId === teacher.account)!.targets.map(t => [t.title, t.done, t.number, t.note]);
  assert.deepEqual(await list("hod"), [["Two papers", null, 2, ""]], "due this year, nothing said yet");
  const page2 = (await myAppraisal(teacher, year, read))!;
  assert.deepEqual([page2.past.map(t => t.title), page2.targets.map(t => t.title)], [["Two papers"], ["Course on drives"]]);
  const carried = { id: randomUUID(), kind: "papers", title: "Two papers", number: 1, year: year + 1, from: next.id };
  await send(teacher, { targets: [later, carried], results: { [next.id]: { done: 1, note: "One is under review" }, [randomUUID()]: { done: 7, note: "not a target of theirs" } } });
  for (const alias of ["hod", "principal"]) assert.deepEqual(await list(alias), [["Two papers", 1, 2, "One is under review"]]);
  assert.equal(Object.keys((await row()).results).length, 1);
  // Last year's page comes back and is changed: this year's stays as it was sent.
  const last = await row(teacher, year - 1);
  await takeBackAppraisal(teacher, { appraisal: last.id, revision: 1 });
  await saveAppraisal(teacher, page({ year: year - 1, revision: 2, targets: [{ ...next, title: "Ten papers", number: 10 }] }), read);
  assert.deepEqual(await list("principal"), [["Two papers", 1, 2, "One is under review"]]);
  assert.deepEqual(await myYears(teacher), [year, year - 1]);
});

test("what is typed is checked box by box, and only this year and the last can be started", async () => {
  await on();
  const teacher = one("faculty"), target = { id: randomUUID(), kind: "papers", title: "P", number: 1, year: year + 1 };
  const problem = async (over: Record<string, unknown>, path: string) => assert.rejects(saveAppraisal(teacher, page(over), read), (e: { issues?: { path: unknown[] }[] }) => { assert.equal(e.issues?.[0].path.join("."), path); return true; });
  await problem({ notes: { papers: { text: "", wrong: true } } }, "notes.papers.text");
  await problem({ targets: [{ ...target, title: " " }] }, "targets.0.title"); await problem({ targets: [{ ...target, number: 0 }] }, "targets.0.number"); await problem({ targets: [{ ...target, year }] }, "targets.0.year");
  await problem({ targets: [target, target] }, "targets"); await problem({ send: true, words: { teaching: "", research: "", service: "" } }, "words.teaching");
  await problem({ targets: Array.from({ length: 13 }, () => ({ ...target, id: randomUUID() })) }, "targets");
  for (const y of [year - 2, year + 1]) { await assert.rejects(saveAppraisal(teacher, page({ year: y }), read), /no longer be started/); assert.equal(await myAppraisal(teacher, y, read), null); }
  assert.equal(await row(), undefined);
});

test("the screens hold no score, no order of teachers and no word about money", () => {
  for (const file of [...globSync("app/appraisal/*.tsx"), "app/actions/appraisal.ts"]) assert.doesNotMatch(readFileSync(file, "utf8"), /\b(scor\w*|rank\w*|rating\w*|points?|pay|salary|increments?|promotion|performance)\b/i, file);
});
