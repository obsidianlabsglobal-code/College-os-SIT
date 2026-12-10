// covers: VTU 2022 regulation 6.9.1 (AICTE activity points), 3.2.3 and 7.5 (internships and projects), 10 Dec
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { addEntry, decideEntry, entryProof, myRecords, pointsOverview, reviewQueue, setPointsTarget, withdrawEntry } from "../lib/degree-records";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const photo = { filename: "drive.png", mime: "image/png", bytes: Buffer.from("\x89PNG fictional") };
const refuses = (run: () => Promise<unknown>) => assert.rejects(run, (e: unknown) => e instanceof WorkflowError || (e as Error).name === "ZodError");

async function clear() {
  const student = as.get("student")!.account;
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND recipient_id=$2 AND kind='student_record'", [i, student]);
  await owner.query("DELETE FROM student_record_entry WHERE institution_id=$1 AND student_id=$2", [i, student]);
  await owner.query("DELETE FROM student_points_target WHERE institution_id=$1 AND student_id=$2", [i, student]);
}
before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await clear();
});
after(async () => { await clear(); await Promise.all([db.end(), owner.end()]); });

test("a student logs an activity with proof; their teacher awards points; others see nothing", async () => {
  const student = as.get("student")!, faculty = as.get("faculty")!;
  const activity = { kind: "activity", category: "Tree plantation and environment", title: "Campus tree drive", started_on: "2026-11-20", points: "10" };
  await refuses(() => addEntry(student, activity, null));
  await refuses(() => addEntry(student, { ...activity, points: "" }, photo));
  await refuses(() => addEntry(faculty, activity, photo));
  await refuses(() => addEntry(student, { ...activity, ended_on: "2026-11-01" }, photo));
  const id = await addEntry(student, activity, photo);

  const queue = await reviewQueue(faculty, "activity");
  assert.ok(queue?.some(e => e.id === id && e.state === "submitted"), "the student's teacher sees it");
  for (const alias of ["replacement", "tenant"]) assert.ok(!(await reviewQueue(as.get(alias)!, "activity"))?.some(e => e.id === id), `${alias} does not`);
  assert.equal(await entryProof(as.get("outsider")!, id), null);
  assert.equal((await entryProof(student, id))?.filename, "drive.png");
  assert.equal((await entryProof(as.get("hod")!, id))?.filename, "drive.png");

  await refuses(() => decideEntry(as.get("replacement")!, { id, decision: "approve" }));
  await refuses(() => decideEntry(faculty, { id, decision: "return" }));
  await decideEntry(faculty, { id, decision: "approve", points: "8" });
  await refuses(() => decideEntry(faculty, { id, decision: "approve", points: "9" }));
  const mine = await myRecords(student, "activity");
  assert.equal(mine?.entries[0].points_awarded, 8);
  assert.equal(mine?.target, 100);
  await setPointsTarget(student, "75");
  assert.equal((await myRecords(student, "activity"))?.target, 75);
  await refuses(() => setPointsTarget(student, "80"));
  const row = (await pointsOverview(faculty)).find(s => s.student === student.account);
  assert.deepEqual([row?.awarded, row?.target], [8, 75]);
  const told = await owner.query("SELECT title FROM notification WHERE institution_id=$1 AND recipient_id=$2 AND kind='student_record'", [i, student.account]);
  assert.match(told.rows[0].title, /8 points/);
});

test("internships and projects: returned with a reason, taken back by the student", async () => {
  const student = as.get("student")!, hod = as.get("hod")!;
  const id = await addEntry(student, { kind: "internship", category: "Industry internship", title: "Summer internship", organisation: "Fictional Power Ltd",
    started_on: "2026-06-01", ended_on: "2026-07-15" }, null);
  await decideEntry(hod, { id, decision: "return", note: "Attach the completion certificate" });
  const mine = await myRecords(student, "internship");
  assert.equal(mine?.entries.find(e => e.id === id)?.state, "returned");
  await withdrawEntry(student, id);
  assert.ok(!(await myRecords(student, "internship"))?.entries.some(e => e.id === id));
  await refuses(() => withdrawEntry(student, id));
});
