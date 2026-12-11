// covers: DH-026
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { departmentDependencies, waitingAges, type DependencyLink } from "../lib/department-dependencies";
import { decideLabAllocation, requestLabAllocation } from "../lib/department-labs";
import { fixtures as f } from "../scripts/fixtures";
import { actor, owner } from "./aura-catalog-support";
import type { Scope } from "../lib/scope";

// Fictional records only, each dated back with the owner pool so the waiting times are known; removed in `after`.
const i = f.institution;
const tag = randomUUID().slice(0, 8);
const ids = { decided: randomUUID(), open: randomUUID(), mech: randomUUID(), purchase: randomUUID(), caseMine: randomUUID(), caseMech: randomUUID(),
  exception: randomUUID(), lab: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const link = (links: DependencyLink[], workflow: string) => links.find(row => row.workflow === workflow)
  ?? { records: 0, waiting: 0, hours: 0, median_hours: null, from_unit: "", to_unit: "", direction: "", oldest_waiting_hours: null };
let hod: Scope, mechHod: Scope, faculty: Scope, replacement: Scope, student: Scope, admin: Scope, principal: Scope;

before(async () => {
  [hod, faculty, student, admin, principal] = await Promise.all([actor("hod", "hod"), actor("faculty", "faculty"), actor("student", "student"), actor("admin", "admin"), actor("principal", "principal")]);
  replacement = await actor("replacement", "faculty");
  mechHod = { ...replacement, role: "hod" };
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3) ON CONFLICT DO NOTHING", [i, replacement.account, f.otherDepartment]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,lab_department_id) VALUES ($1,$2,$3,'room','Fictional ECE block',$4)",
    [i, ids.lab, `Dependency lab ${tag}`, f.department]);
});
after(async () => {
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=$2", [i, ids.lab]);
  await owner.query("DELETE FROM lab_allocation WHERE institution_id=$1 AND resource_id=$2", [i, ids.lab]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, ids.lab]);
  await owner.query("DELETE FROM allocation_proposal WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.decided, ids.open, ids.mech]]);
  await owner.query("DELETE FROM procurement_request WHERE institution_id=$1 AND id=$2", [i, ids.purchase]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.caseMine, ids.caseMech]]);
  await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND id=$2", [i, ids.exception]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3", [i, replacement.account, f.otherDepartment]);
  await Promise.all([db.end(), owner.end()]);
});

test("a head of department sees what waits on other offices and on their department, with time passed and open items", async () => {
  const before = await departmentDependencies(hod);
  const agesBefore = await waitingAges(hod);
  assert.deepEqual(before.departments.map(d => d.id), [f.department]);
  assert.equal(before.to, date(0));
  assert.equal(before.from, date(-89), "the period defaults to the last 90 days");
  const earlierBefore = await departmentDependencies(hod, { from: date(-60), to: date(-30) });

  // Sent to the office: one allocation decided after 72 hours, one still waiting for 48 hours; one from another department.
  await owner.query(`INSERT INTO allocation_proposal (institution_id,id,offering_id,faculty_id,proposed_by,reason,state,decided_by,decided_at,decision_reason,created_at) VALUES
    ($1,$2,$4,$5,$7,'Fictional','approved',$8,now()-interval '7 days','Fictional',now()-interval '10 days'),
    ($1,$3,$4,$6,$7,'Fictional','proposed',NULL,NULL,NULL,now()-interval '2 days'),
    ($1,$9,$10,$6,$11,'Fictional','proposed',NULL,NULL,NULL,now()-interval '1 day')`,
  [i, ids.decided, ids.open, f.offering, faculty.account, replacement.account, hod.account, admin.account, ids.mech, f.otherDepartmentOffering, mechHod.account]);
  // A purchase request the office sent on after 48 hours, now waiting for the principal for 24 hours.
  await owner.query(`INSERT INTO procurement_request (institution_id,id,department_id,requested_by,item,quantity,purpose,needed_by,state,requested_at,submitted_by,submitted_at,recommendation)
    VALUES ($1,$2,$3,$4,$5,2,'Fictional',current_date+30,'submitted',now()-interval '3 days',$6,now()-interval '1 day','Lowest quote')`,
  [i, ids.purchase, f.department, hod.account, `Oscilloscope ${tag}`, admin.account]);
  // Sent to the department: an open department case and an attendance exception request; one case for the other department.
  await owner.query(`INSERT INTO case_record (institution_id,id,kind,subject_id,department_id,opened_by,title,body,created_at) VALUES
    ($1,$2,'department',$4,$5,$4,$7,'Fictional',now()-interval '1 day'),($1,$3,'department',$4,$6,$4,$8,'Fictional',now()-interval '1 day')`,
  [i, ids.caseMine, ids.caseMech, student.account, f.department, f.otherDepartment, `Lab request ${tag}`, `Workshop request ${tag}`]);
  await owner.query(`INSERT INTO attendance_exception (institution_id,id,student_id,starts_on,ends_on,kind,reason,created_at)
    VALUES ($1,$2,$3,current_date,current_date+1,'medical','Fictional',now()-interval '5 hours')`, [i, ids.exception, student.account]);
  // A lab allocation the office decided through the booking queue.
  const lab = await requestLabAllocation(hod, { room: ids.lab, offering: f.offering, purpose: `Dependency ${tag}`, repeat: "once", first_on: date(5), starts: "11:00", minutes: 60 });
  await decideLabAllocation(admin, { allocation: lab.id, decision: "approved", reason: "Fictional" });

  const now = await departmentDependencies(hod);
  // SLA ageing: the new waits land in their buckets; the other department's waiting allocation is not counted.
  const ages = await waitingAges(hod), grew = (label: string, side: "ours" | "theirs") =>
    ages.find(row => row.label === label)![side] - agesBefore.find(row => row.label === label)![side];
  assert.deepEqual(ages.map(row => row.label), ["Under a day", "1 to 3 days", "3 to 7 days", "1 to 2 weeks", "2 to 4 weeks", "Over 4 weeks"]);
  assert.equal(grew("Under a day", "ours"), 1, "the exception request waits on the department for 5 hours");
  assert.equal(grew("1 to 3 days", "ours"), 1, "the department case waits on the department for a day");
  assert.equal(grew("1 to 3 days", "theirs"), 2, "the allocation (2 days) and the purchase (1 day) wait on other offices");
  assert.deepEqual(await waitingAges(admin), [], "only heads of department");
  const delta = (workflow: string) => {
    const [a, b] = [link(before.links, workflow), link(now.links, workflow)];
    return { records: b.records - a.records, waiting: b.waiting - a.waiting, hours: Math.round((b.hours - a.hours) * 10) / 10, row: b };
  };
  const allocation = delta("allocation");
  assert.deepEqual([allocation.records, allocation.waiting], [2, 1], "the other department's proposal is not counted");
  assert.ok(Math.abs(allocation.hours - 120) <= 0.3, `72 h decided plus 48 h waiting, got ${allocation.hours}`);
  assert.deepEqual([allocation.row.direction, allocation.row.from_unit, allocation.row.to_unit], ["outgoing", "Your department", "Office"]);
  const purchase = delta("purchase"), decision = delta("purchase_decision");
  assert.deepEqual([purchase.records, purchase.waiting], [1, 0]);
  assert.ok(Math.abs(purchase.hours - 48) <= 0.3, `${purchase.hours}`);
  assert.deepEqual([decision.records, decision.waiting, decision.row.from_unit, decision.row.to_unit], [1, 1, "Office", "Principal"]);
  assert.ok(Math.abs(decision.hours - 24) <= 0.3, `${decision.hours}`);
  const booking = delta("lab");
  assert.deepEqual([booking.records, booking.waiting], [1, 0], "a decided lab booking counts as a finished hand-off");
  const cases = delta("department_case"), exception = delta("exception");
  assert.deepEqual([cases.records, cases.waiting, cases.row.direction, cases.row.to_unit], [1, 1, "incoming", "Your department"]);
  assert.deepEqual([exception.records, exception.waiting, exception.row.from_unit], [1, 1, "Students"]);
  for (const row of now.links) if (row.records < 3) assert.equal(row.median_hours, null, "medians are withheld for small groups");

  const open = (title: string) => now.open.filter(item => item.title === title);
  assert.deepEqual(open(`Purchase · Oscilloscope ${tag}`).map(item => [item.waiting_on, item.href]), [["Principal", `/procurement#purchase-${ids.purchase}`]]);
  assert.deepEqual(open(`Lab request ${tag}`).map(item => [item.waiting_on, item.href]), [["Your department", `/cases?kind=department#case-${ids.caseMine}`]]);
  assert.ok(now.open.some(item => item.href === `/attendance-exceptions#exception-${ids.exception}`));
  assert.ok(!now.open.some(item => item.title === `Workshop request ${tag}`), "another department's case is not listed");
  assert.equal(now.open.filter(item => item.workflow === "allocation").length - before.open.filter(item => item.workflow === "allocation").length, 1);
  assert.ok(now.open.every(item => item.href.startsWith("/") && !item.href.startsWith("//")));

  // The other department's head sees their own hand-offs only.
  const mech = await departmentDependencies(mechHod);
  assert.ok(mech.open.some(item => item.title === `Workshop request ${tag}`));
  assert.ok(!mech.open.some(item => item.title === `Lab request ${tag}` || item.title === `Purchase · Oscilloscope ${tag}`));

  // A period that ends before these records leaves them out.
  const earlier = await departmentDependencies(hod, { from: date(-60), to: date(-30) });
  assert.deepEqual(earlier.links.map(row => [row.workflow, row.records]), earlierBefore.links.map(row => [row.workflow, row.records]));
  assert.deepEqual([earlier.from, earlier.to], [date(-60), date(-30)]);
});

test("other departments, other roles and other institutions are refused", async () => {
  await rejects(() => departmentDependencies(hod, { department: f.otherDepartment }), /department you head/);
  assert.deepEqual((await departmentDependencies(hod, { department: f.department })).departments.map(d => d.id), [f.department]);
  await rejects(() => departmentDependencies(hod, { from: date(0), to: date(-5) }), /on or after/);
  await rejects(() => departmentDependencies(hod, { from: date(-400), to: date(0) }), /at most one year/);
  await rejects(() => departmentDependencies(hod, { department: f.department, extra: 1 }));
  for (const other of [faculty, student, admin, principal]) await rejects(() => departmentDependencies(other), /heads of department/);
  await rejects(() => departmentDependencies({ ...hod, institution: f.otherInstitution }), /heads of department/);
  // A head whose post has ended sees nothing.
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3", [i, mechHod.account, f.otherDepartment]);
  await rejects(() => departmentDependencies(mechHod), /heads of department/);
});
