import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { decideCie, proposeCie } from "../lib/cie";
import { teacherGrid } from "../lib/internal-marks";
import { addExperiment, copyLabTotals, LAB_DEFAULT_MAX, labTotal, ownLab, parseLabRow, saveLabMarks, scaleTo, setLabScheme, teacherLab } from "../lib/lab-records";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const offerings = [fixtures.offering, fixtures.otherOffering, fixtures.otherDepartmentOffering];
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const scheme = { conduct_max: 10, record_max: 10, viva_max: 5 };
let exp1 = "";

async function clean() {
  await owner.query("DELETE FROM lab_experiment_mark WHERE institution_id=$1 AND experiment_id IN (SELECT id FROM lab_experiment WHERE institution_id=$1 AND offering_id=ANY($2))", [i, offerings]);
  await owner.query("DELETE FROM lab_experiment WHERE institution_id=$1 AND offering_id=ANY($2)", [i, offerings]);
  await owner.query("DELETE FROM lab_record_scheme WHERE institution_id=$1 AND offering_id=ANY($2)", [i, offerings]);
  await owner.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id IN (SELECT id FROM internal_assessment WHERE institution_id=$1 AND offering_id=ANY($2))", [i, offerings]);
  await owner.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND offering_id=ANY($2)", [i, offerings]);
  await owner.query("DELETE FROM cie_component WHERE institution_id=$1 AND plan_id IN (SELECT id FROM cie_plan WHERE institution_id=$1 AND offering_id=ANY($2))", [i, offerings]);
  await owner.query("DELETE FROM cie_plan WHERE institution_id=$1 AND offering_id=ANY($2)", [i, offerings]);
}
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await clean();
});
after(async () => { await clean(); await Promise.all([db.end(), owner.end()]); });

const student = () => as.get("student")!.account;
async function ended<T>(alias: string, run: () => Promise<T>) {
  const { account, role } = as.get(alias)!;
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role=$3", [i, account, role]);
  try { return await run(); } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role=$3", [i, account, role]);
  }
}

test("lab rows, totals and scaling", () => {
  assert.deepEqual(parseLabRow({ conduct: "8", record: "9.5", viva: "" }, scheme), { absent: false, conduct: 8, record: 9.5, viva: null });
  assert.deepEqual(parseLabRow({ conduct: "ab", record: "", viva: "AB" }, scheme), { absent: true, conduct: null, record: null, viva: null });
  assert.equal(parseLabRow({ conduct: "", record: "", viva: "" }, scheme), null);
  assert.equal(parseLabRow({ conduct: "AB", record: "5", viva: "" }, scheme), "invalid");
  assert.equal(parseLabRow({ conduct: "8", record: "8", viva: "6" }, scheme), "invalid");
  const t = labTotal(scheme, [{ absent: false, conduct: 8, record: 9, viva: 4 }, undefined, { absent: true, conduct: null, record: null, viva: null }]);
  assert.deepEqual(t, { counted: 2, scored: 21, max: 50, percent: 42 });
  assert.equal(scaleTo(21, 50, 25), 10.5);
  assert.deepEqual(labTotal(scheme, [undefined]), { counted: 0, scored: 0, max: 0, percent: null });
});

test("only a current teacher of the offering keeps experiments and maximums; the default is labelled unconfirmed", async () => {
  const faculty = as.get("faculty")!;
  const input = { offering: fixtures.offering, number: "1", title: "Verification of Ohm's law" };
  for (const alias of ["student", "replacement", "hod", "admin", "principal", "tenant"]) await rejects(() => addExperiment(as.get(alias)!, input));
  await rejects(() => addExperiment(faculty, { ...input, offering: fixtures.otherDepartmentOffering }));
  await ended("faculty", () => rejects(() => addExperiment(faculty, input)));
  await rejects(() => addExperiment(faculty, { ...input, title: " " }));
  exp1 = await addExperiment(faculty, input);
  await rejects(() => addExperiment(faculty, { ...input, title: "Again" }), /already exists/);
  const lab = await teacherLab(faculty, fixtures.offering);
  assert.equal(lab?.scheme.confirmed, false);
  assert.equal(lab?.scheme.viva_max, LAB_DEFAULT_MAX.viva);
  assert.deepEqual(lab?.experiments.map(e => [e.number, e.title]), [[1, "Verification of Ohm's law"]]);
  assert.equal(await teacherLab(as.get("replacement")!, fixtures.offering), null);
  assert.equal(await teacherLab(as.get("hod")!, fixtures.offering), null);
  for (const alias of ["student", "hod", "tenant", "replacement"])
    await rejects(() => setLabScheme(as.get(alias)!, { offering: fixtures.offering, conduct_max: 20, record_max: 10, viva_max: 10 }));
  await setLabScheme(faculty, { offering: fixtures.offering, conduct_max: 20, record_max: 10, viva_max: 10 });
  assert.equal((await teacherLab(faculty, fixtures.offering))?.scheme.confirmed, true);
  const { rows: [audit] } = await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='lab_record.scheme_set'", [i, fixtures.offering]);
  assert.ok(audit.n >= 1);
});

test("marks are validated, limited to the roster and the course's teacher, and visible to the student", async () => {
  const faculty = as.get("faculty")!;
  const row = (value: Partial<Record<"conduct" | "record" | "viva", string>>, who = student()) => ({ experiment: exp1, entries: [{ student: who, conduct: "", record: "", viva: "", ...value }] });
  await rejects(() => saveLabMarks(faculty, row({ conduct: "21" })), /Enter conduct/);
  await rejects(() => saveLabMarks(faculty, row({ conduct: "5" }, as.get("outsider")!.account)), /currently on this course/);
  for (const alias of ["replacement", "student", "hod", "tenant", "admin"]) await rejects(() => saveLabMarks(as.get(alias)!, row({ conduct: "5" })));
  await ended("faculty", () => rejects(() => saveLabMarks(faculty, row({ conduct: "5" }))));
  assert.equal(await saveLabMarks(faculty, row({ conduct: "18", record: "9", viva: "7.5" })), 1);
  assert.equal(await saveLabMarks(faculty, row({ conduct: "18", record: "9", viva: "7.5" })), 0);
  await rejects(() => setLabScheme(faculty, { offering: fixtures.offering, conduct_max: 10, record_max: 10, viva_max: 10 }), /above these maximums/);
  const [mine] = await ownLab(as.get("student")!);
  assert.equal(mine.offering_id, fixtures.offering);
  assert.deepEqual(mine.experiments[0].mark, { experiment_id: exp1, student_id: student(), absent: false, conduct: 18, record: 9, viva: 7.5 });
  assert.deepEqual(await ownLab(as.get("outsider")!), []);
  assert.deepEqual(await ownLab(as.get("faculty")!), []);
  assert.deepEqual(await ownLab(as.get("tenant")!), []);
  await ended("student", async () => assert.deepEqual(await ownLab(as.get("student")!), []));
});

test("lab totals are copied into the approved Lab work component as a draft through internal marks", async () => {
  const faculty = as.get("faculty")!;
  await rejects(() => copyLabTotals(faculty, { offering: fixtures.offering }), /no approved Lab work/);
  const plan = await proposeCie(faculty, { offering: fixtures.offering, components: [
    { name: "Internal tests", kind: "written_test", max_marks: 30, weight: 75 }, { name: "Lab work", kind: "lab", max_marks: 20, weight: 25 }] });
  await decideCie(as.get("hod")!, { plan, decision: "approved" });
  for (const alias of ["student", "replacement", "hod", "tenant"]) await rejects(() => copyLabTotals(as.get(alias)!, { offering: fixtures.offering }));
  const { changed } = await copyLabTotals(faculty, { offering: fixtures.offering });
  assert.equal(changed, 1);
  const grid = await teacherGrid(faculty, fixtures.offering);
  const lab = grid!.assessments.find(a => a.name === "Lab work")!;
  assert.equal(lab.max_marks, 20);
  assert.equal(lab.published_at, null);
  // 34.5 of 40 scaled to 20 is 17.25, rounded to the nearest half.
  assert.equal(grid!.students.find(s => s.id === student())!.entries[lab.id].marks, 17.5);
  assert.equal((await copyLabTotals(faculty, { offering: fixtures.offering })).changed, 0);
});
