// covers: FC-025
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addDevelopmentRecord, changeDevelopmentPlan, developmentPlans } from "../lib/faculty-records";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"]): Scope => ({ institution: f.institution, account: id.get(alias)!, role });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
before(async () => {
  for (const alias of ["faculty", "replacement", "hod", "student"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("a teacher plans development ahead, records it as done or drops it, and the HOD sees the department's plans", async () => {
  const riya = as("faculty", "faculty"), tag = randomUUID().slice(0, 6);
  const made: string[] = [];
  try {
    for (const who of [as("hod", "hod"), as("student", "student")])
      await assert.rejects(changeDevelopmentPlan(who, { operation: "plan", department: f.department, title: "x", target: ist(30), hours: 4 }), /unavailable|out of date|can do this/);
    await assert.rejects(changeDevelopmentPlan(riya, { operation: "plan", department: f.department, title: "Past", target: ist(-1), hours: 4 }), /future target/);
    await assert.rejects(changeDevelopmentPlan(as("replacement", "faculty"), { operation: "plan", department: f.department, title: "Not my department", target: ist(30), hours: 4 }), /department you teach/);
    const workshop = await changeDevelopmentPlan(riya, { operation: "plan", department: f.department, title: `Power electronics workshop ${tag}`, target: ist(30), hours: 12 });
    const course = await changeDevelopmentPlan(riya, { operation: "plan", department: f.department, title: `Online course ${tag}`, target: ist(60), hours: 20 });
    made.push(workshop, course);
    assert.deepEqual((await developmentPlans(riya)).filter(p => made.includes(p.id)).map(p => p.state), ["planned", "planned"]);
    assert.ok((await developmentPlans(as("hod", "hod"))).some(p => p.id === workshop && p.faculty === "Riya Rao"), "the HOD sees department plans");
    assert.equal((await developmentPlans(as("student", "student"))).length, 0);

    // Recording against the plan marks it done; another teacher cannot use or drop it.
    const record = await addDevelopmentRecord(riya, { department: f.department, title: `Power electronics workshop ${tag}`, completed: ist(0), hours: 12, evidence: "Certificate PE-1", plan: workshop });
    made.push(record);
    await assert.rejects(addDevelopmentRecord(riya, { department: f.department, title: "Again", completed: ist(0), hours: 1, evidence: "x", plan: workshop }), /not open/);
    await assert.rejects(changeDevelopmentPlan(as("replacement", "faculty"), { operation: "drop", plan: course }), /unavailable|out of date|can do this/);
    await changeDevelopmentPlan(riya, { operation: "drop", plan: course });
    await assert.rejects(changeDevelopmentPlan(riya, { operation: "drop", plan: course }), /unavailable|out of date|can do this/);
    const states = Object.fromEntries((await developmentPlans(riya)).filter(p => made.includes(p.id)).map(p => [p.id, p.state]));
    assert.deepEqual([states[workshop], states[course]], ["done", "dropped"]);
  } finally {
    await owner.query("DELETE FROM development_plan WHERE institution_id=$1 AND id = ANY($2::uuid[])", [f.institution, made]);
    await owner.query("DELETE FROM development_record WHERE institution_id=$1 AND id = ANY($2::uuid[])", [f.institution, made]);
  }
});
