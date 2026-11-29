// covers: LE-003
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { cohortIndicators, decideIndicators, indicatorCatalogue, indicatorSets, proposeIndicators, type CohortValue, type Indicator } from "../lib/indicators";
import { cohortProgress } from "../lib/department";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const assignment = randomUUID();
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
// The indicator set is one per college, so the suite sets aside any existing versions and puts them back afterwards.
let saved: { sets: Record<string, unknown>[]; indicators: Record<string, unknown>[] } = { sets: [], indicators: [] };

async function wipe() {
  await owner.query("DELETE FROM cohort_indicator WHERE institution_id=$1", [i]);
  await owner.query("DELETE FROM cohort_indicator_set WHERE institution_id=$1", [i]);
}
async function restore(table: string, rows: Record<string, unknown>[]) {
  for (const row of rows) {
    const cols = Object.keys(row);
    await owner.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map((_, n) => `$${n + 1}`).join(",")})`, cols.map(c => row[c]));
  }
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  saved = { sets: (await owner.query("SELECT * FROM cohort_indicator_set WHERE institution_id=$1", [i])).rows,
    indicators: (await owner.query("SELECT * FROM cohort_indicator WHERE institution_id=$1", [i])).rows };
  await wipe();
  // One published result at 30% for the student, so Section A has a student below the attainment line.
  await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,$4,'Fictional',now()-interval '2 days',10,now()-interval '5 days')`, [i, assignment, fixtures.offering, `Indicator check ${assignment.slice(0, 6)}`]);
  const { rows: [s] } = await owner.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
    VALUES ($1,$2,$3,'Fictional',now()-interval '3 days',gen_random_uuid()) RETURNING id`, [i, assignment, as.get("student")!.account]);
  await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,3,'Fictional',now())", [i, s.id]);
});
after(async () => {
  await wipe();
  await restore("cohort_indicator_set", saved.sets);
  await restore("cohort_indicator", saved.indicators);
  await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=$2)", [i, assignment]);
  await owner.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=$2", [i, assignment]);
  await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [i, assignment]);
  await Promise.all([db.end(), owner.end()]);
});

const pick = (...entries: [string, number][]) => entries.map(([indicator, target]) => ({ indicator, target }));

test("the office proposes indicators with targets and the principal returns, then approves, with a reason", async () => {
  const [admin, principal] = [as.get("admin")!, as.get("principal")!];
  for (const alias of ["principal", "hod", "faculty", "student", "tenant"])
    await rejects(() => proposeIndicators(as.get(alias)!, { indicators: pick(["attendance", 75]) }));
  await rejects(() => proposeIndicators(admin, { indicators: pick(["attendance", 75], ["attendance", 80]) }), /once/);
  await rejects(() => proposeIndicators(admin, { indicators: pick(["attendance", 120]) }));
  await rejects(() => proposeIndicators(admin, { indicators: pick(["pass_rate", 50]) }));
  await rejects(() => proposeIndicators(admin, { indicators: [] }));

  const first = await proposeIndicators(admin, { note: "First set for the pilot", indicators: pick(["attendance", 75], ["average_score", 60]) });
  await rejects(() => proposeIndicators(admin, { indicators: pick(["attendance", 70]) }), /already waiting/);
  assert.equal((await cohortIndicators(principal)).set, null, "a proposal is not shown on the board until approved");
  for (const alias of ["admin", "hod", "faculty", "student"]) await rejects(() => decideIndicators(as.get(alias)!, { set: first, decision: "approved", reason: "x" }));
  await rejects(() => decideIndicators(principal, { set: first, decision: "approved" }));
  await decideIndicators(principal, { set: first, decision: "returned", reason: "Track students below the attainment line too." });
  await rejects(() => decideIndicators(principal, { set: first, decision: "approved", reason: "x" }), /already decided/);

  const second = await proposeIndicators(admin, { indicators: pick(["attendance", 75], ["below_line", 20], ["results_published", 90.5]) });
  await decideIndicators(principal, { set: second, decision: "approved", reason: "Matches the academic plan." });
  const sets = await indicatorSets(admin);
  assert.deepEqual(sets.map(s => [s.version, s.state]), [[2, "approved"], [1, "returned"]]);
  assert.equal(sets[1].reason, "Track students below the attainment line too.");
  assert.deepEqual(sets[0].indicators.map(x => [x.indicator, x.direction, x.target]),
    [["attendance", "at_least", 75], ["below_line", "at_most", 20], ["results_published", "at_least", 90.5]]);
  assert.ok(sets[0].indicators.every(x => x.definition === indicatorCatalogue[x.indicator].definition), "the definition is frozen with the version");
  for (const alias of ["hod", "faculty", "student", "tenant"]) assert.deepEqual(await indicatorSets(as.get(alias)!), [], alias);
});

test("the cohort board shows only approved indicators, each against its target", async () => {
  const principal = as.get("principal")!;
  const board = await cohortIndicators(principal);
  assert.equal(board.set?.version, 2);
  assert.equal(board.set?.decider, "Leela Varma");
  const raw = await cohortProgress(principal);
  assert.equal(board.rows.length, raw.length);
  const a = board.rows.find(r => r.section === "Section A" && r.term === "Term 1")!;
  assert.ok(a.students >= 1);
  assert.deepEqual(Object.keys(a.values).sort(), ["attendance", "below_line", "results_published"], "the unapproved average score is not shown");
  assert.ok(a.values.below_line!.value! > 0, "the 30% result counts below the attainment line");
  const approved: Indicator[] = board.set!.indicators;
  for (const row of board.rows) for (const x of approved) {
    const v: CohortValue = row.values[x.indicator]!;
    assert.equal(v.meets, v.value === null ? null : x.direction === "at_least" ? v.value >= x.target : v.value <= x.target);
  }
  const rawA = raw.find(r => r.section === "Section A" && r.term === "Term 1")!;
  assert.equal(a.values.attendance!.value, rawA.marked ? Math.round(1000 * rawA.present / rawA.marked) / 10 : null);
  for (const alias of ["admin", "hod", "faculty", "student"]) assert.deepEqual(await cohortIndicators(as.get(alias)!), { set: null, rows: [] }, alias);
});

test("a new approved version replaces the old one, and approved versions cannot be edited", async () => {
  const [admin, principal] = [as.get("admin")!, as.get("principal")!];
  const third = await proposeIndicators(admin, { indicators: pick(["average_score", 65]) });
  assert.equal((await cohortIndicators(principal)).set?.version, 2, "the approved set stays while a revision waits");
  await decideIndicators(principal, { set: third, decision: "approved", reason: "Simplified for the term review." });
  assert.deepEqual((await indicatorSets(principal)).map(s => [s.version, s.state]), [[3, "approved"], [2, "replaced"], [1, "returned"]]);
  assert.deepEqual(Object.keys((await cohortIndicators(principal)).rows.find(r => r.section === "Section A")!.values), ["average_score"]);
  const { rows: events } = await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, third]);
  assert.deepEqual(events.map(e => [e.action, e.revision]), [["indicators.proposed", 3], ["indicators.approved", 3]]);
  await assert.rejects(db.query("UPDATE cohort_indicator SET target=10 WHERE institution_id=$1 AND set_id=$2", [i, third]), /permission denied/);
  await assert.rejects(db.query("DELETE FROM cohort_indicator_set WHERE institution_id=$1 AND id=$2", [i, third]), /permission denied/);
});
