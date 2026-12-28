// covers: OP-012, OP-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { addDeskMember, advanceRequest, assignRequest, createRequest, removeDeskMember, requests, requestStaff, rerouteRequest, serviceDesks, setRequestRoute } from "../lib/connected";
import { assignCase, openCase } from "../lib/cases";
import { notifications, runJobs } from "../lib/automation";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
let colleague: Scope;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
async function ask(category: Parameters<typeof createRequest>[2], text: string) {
  await createRequest(as.get("student")!, `${text} ${tag}`, category);
  return (await owner.query<{ id: string; desk: string }>("SELECT id,desk FROM service_request WHERE institution_id=$1 AND description=$2", [i, `${text} ${tag}`])).rows[0];
}
const cleanDesks = async () => {
  await owner.query("DELETE FROM service_desk_member WHERE institution_id=$1", [i]);
  await owner.query("DELETE FROM service_request_route WHERE institution_id=$1", [i]);
};

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  colleague = { ...as.get("replacement")!, role: "admin" };
  await owner.query(`INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin')
    ON CONFLICT (institution_id,account_id,role,department_id) DO UPDATE SET ended_at=NULL`, [i, colleague.account]);
  await cleanDesks();
});
after(async () => {
  const ids = (await owner.query("SELECT id FROM service_request WHERE institution_id=$1 AND description LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  const cases = (await owner.query("SELECT id FROM case_record WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [i, [...ids, ...cases]]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, [...ids, ...cases]]);
  await owner.query("DELETE FROM service_request WHERE institution_id=$1 AND id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [i, cases]);
  await cleanDesks();
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [i, colleague.account]);
  await Promise.all([db.end(), owner.end()]);
});

test("the office staffs desks and routes kinds of request; a request reaches its desk, whose members see it first and alone may take it", async () => {
  const admin = as.get("admin")!;
  for (const other of ["student", "faculty", "hod", "principal"]) {
    assert.equal(await serviceDesks(as.get(other)!), null);
    await rejects(() => addDeskMember(as.get(other)!, { desk: "examinations", account: colleague.account }), /unavailable|out of date|can do this/);
    await rejects(() => setRequestRoute(as.get(other)!, { category: "examinations", desk: "examinations" }), /unavailable|out of date|can do this/);
  }
  await rejects(() => addDeskMember({ ...as.get("tenant")!, role: "admin" }, { desk: "examinations", account: colleague.account }), /unavailable|out of date|can do this/);
  await rejects(() => addDeskMember(admin, { desk: "examinations", account: as.get("faculty")!.account }), /current member of the office staff/);
  await rejects(() => addDeskMember(admin, { desk: "general", account: colleague.account }), undefined);
  const seat = await addDeskMember(admin, { desk: "examinations", account: colleague.account });
  await rejects(() => addDeskMember(admin, { desk: "examinations", account: colleague.account }), /already on that desk/);
  await setRequestRoute(admin, { category: "examinations", desk: "examinations" });
  await setRequestRoute(admin, { category: "fees", desk: "accounts" });
  const board = (await serviceDesks(admin))!;
  assert.deepEqual(board.desks.find(d => d.desk === "examinations")?.members.map(m => m.name), ["Rohan Roy"]);
  assert.deepEqual(board.routes.filter(r => ["examinations", "fees", "library"].includes(r.category)).map(r => [r.category, r.desk]),
    [["examinations", "examinations"], ["fees", "accounts"], ["library", "general"]], "a kind without a rule goes to the general office");
  assert.deepEqual((await requestStaff(admin)).find(p => p.id === colleague.account)?.desks, ["examinations"]);

  const exam = await ask("examinations", "Revaluation of the maths paper");
  assert.equal(exam.desk, "examinations");
  const fees = await ask("fees", "Fee receipt copy");
  assert.equal(fees.desk, "general", "the accounts desk has nobody on it, so the general office takes it");
  const letter = await ask("enrollment_letter", "Bonafide letter for a bank");
  assert.equal(letter.desk, "general");
  await rejects(() => createRequest(as.get("student")!, "x", "parking" as never));

  const queue = await requests(colleague);
  assert.equal(queue.find(r => r.id === exam.id)?.my_desk, true);
  assert.ok(queue.findIndex(r => r.id === exam.id) < queue.findIndex(r => r.id === letter.id), "desk members see their desk's queue first");
  assert.ok((await requests(colleague, "desk")).every(r => r.desk === "examinations"));
  assert.ok(!(await requests(admin, "desk")).some(r => r.id === exam.id), "the desk view is only the person's own desks");
  assert.ok((await requests(admin)).some(r => r.id === exam.id && r.can_act === false), "the rest of the office can see it but not take it");

  // OP-013: only current members of the desk may own or claim a desk request.
  await rejects(() => assignRequest(admin, exam.id, admin.account), /member of the desk/);
  await rejects(() => advanceRequest(admin, exam.id, "in_progress"), /unavailable|out of date|can do this/);
  await assignRequest(admin, exam.id, colleague.account);
  await advanceRequest(colleague, exam.id, "in_progress");
  await advanceRequest(colleague, exam.id, "resolved", "Revaluation fee waived; result in two weeks");
  await assignRequest(admin, letter.id, colleague.account);  // the general office is the whole office

  // New requests page the desk, not the whole office.
  const paged = await ask("examinations", "Hall ticket correction");
  for (let n = 0; n < 40; n++) {
    await runJobs({ worker: "service-desk-test" });
    if ((await notifications(colleague)).some(m => m.entity_id === paged.id)) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok((await notifications(colleague)).some(m => m.entity_id === paged.id && m.title === "New service request awaiting review"));
  assert.ok(!(await notifications(admin)).some(m => m.entity_id === paged.id), "office staff not on the desk are not paged");

  // The office moves a request to another desk; an owner who is not on that desk is released.
  await assignRequest(admin, fees.id, admin.account);
  await rerouteRequest(admin, { id: fees.id, desk: "examinations" });
  const moved = (await requests(admin)).find(r => r.id === fees.id)!;
  assert.deepEqual([moved.desk, moved.assigned_to], ["examinations", null]);
  await rejects(() => rerouteRequest(admin, { id: fees.id, desk: "examinations" }), /already on that desk/);
  await rejects(() => rerouteRequest(as.get("student")!, { id: fees.id, desk: "general" }), /unavailable|out of date|can do this/);
  await rejects(() => rerouteRequest(admin, { id: exam.id, desk: "general" }), /closed/);

  // Taking someone off a desk ends their authority there; with nobody left the kind falls back to the general office.
  await removeDeskMember(admin, seat);
  await rejects(() => removeDeskMember(admin, seat), /already removed/);
  await rejects(() => assignRequest(admin, fees.id, colleague.account), /member of the desk/);
  assert.equal((await ask("examinations", "Duplicate mark sheet")).desk, "general");
  const actions = (await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, seat])).rows.map(r => r.action);
  assert.deepEqual(actions, ["service_desk.member_added", "service_desk.member_removed"]);
});

test("tasks go only to currently authorized staff: a desk member who leaves the office loses the desk, and repairs cannot go to them", async () => {
  const admin = as.get("admin")!;
  await addDeskMember(admin, { desk: "library", account: colleague.account });
  await setRequestRoute(admin, { category: "library", desk: "library" });
  const overdue = await ask("library", "Fine waiver for a late return");
  assert.equal(overdue.desk, "library");
  await assignRequest(admin, overdue.id, colleague.account);
  const repair = await openCase(as.get("faculty")!, { kind: "facility", title: `Shelf loose ${tag}`, body: "Library shelf 4 wobbles" });
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [i, colleague.account]);
  try {
    assert.equal((await serviceDesks(admin))!.desks.find(d => d.desk === "library")?.members.length, 0, "a person who left the office is not shown on a desk");
    assert.equal((await ask("library", "Library card replacement")).desk, "general", "a desk with no current member falls back to the general office");
    await rejects(() => advanceRequest(colleague, overdue.id, "in_progress"), /unavailable|out of date|can do this/);
    await rejects(() => assignRequest(admin, overdue.id, colleague.account), /active administrative staff/);
    await rejects(() => assignCase(admin, { case: repair, assignee: colleague.account }), /current staff/);
    await rejects(() => addDeskMember(admin, { desk: "transport", account: colleague.account }), /current member of the office staff/);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [i, colleague.account]);
  }
});
