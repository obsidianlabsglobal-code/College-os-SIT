import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createAssignment, publishAssignment, studentAssignmentSummaries, submitAssignment } from "../lib/assignments";
import { dueGroup, dueIn, groupByDue } from "../lib/todo";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { fixtures as f, demoEmail } from "../scripts/fixtures";

const now = new Date("2026-12-07T06:30:00Z"); // 12:00 in Asia/Kolkata
const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

test("to-do groups open work by due state and keeps submitted work in Done", () => {
  assert.equal(dueGroup({ deadline: at(-1), submitted: false }, now), "overdue");
  assert.equal(dueGroup({ deadline: at(-1), submitted: true }, now), "done");
  assert.equal(dueGroup({ deadline: at(0), submitted: false }, now), "week");
  assert.equal(dueGroup({ deadline: at(24 * 7), submitted: false }, now), "week");
  assert.equal(dueGroup({ deadline: at(24 * 7 + 1), submitted: false }, now), "later");
  const groups = groupByDue([
    { id: "a", deadline: at(48), submitted: false }, { id: "b", deadline: at(2), submitted: false },
    { id: "c", deadline: at(-48), submitted: false }, { id: "d", deadline: at(-2), submitted: false },
    { id: "e", deadline: at(-5), submitted: true }, { id: "f", deadline: at(-1), submitted: true },
    { id: "g", deadline: at(500), submitted: false },
  ], now);
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.map(x => x.id)])),
    { overdue: ["d", "c"], week: ["b", "a"], later: ["g"], done: ["f", "e"], before: [] });
  assert.equal(dueGroup({ deadline: at(-48), submitted: false, before_joining: true }, now), "before", "closed before they joined: never overdue");
});

test("due phrases count calendar days in the college's time zone", () => {
  const tz = "Asia/Kolkata";
  assert.equal(dueIn(at(3), now, tz), "Due today");
  assert.equal(dueIn(at(-3), now, tz), "Deadline passed today");
  assert.equal(dueIn(at(14), now, tz), "Due tomorrow"); // 02:00 next day local
  assert.equal(dueIn(at(72), now, tz), "Due in 3 days");
  assert.equal(dueIn(at(-24), now, tz), "1 day late");
  assert.equal(dueIn(at(-72), now, tz), "3 days late");
});

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const people: Record<string, string> = {};
const viewer = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ account: people[alias], role, institution });

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) {
    assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname), "Integration tests require local test databases.");
  }
  const { rows } = await owner.query<{ id: string; email: string }>('SELECT id,email FROM "user" WHERE email LIKE $1', ["%@nexus.example.invalid"]);
  for (const alias of ["student", "faculty", "outsider", "tenant"]) {
    const record = rows.find(row => row.email === demoEmail(alias));
    assert.ok(record, "Seed the fictional accounts before running integration tests.");
    people[alias] = record.id;
  }
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("the to-do source shows only the student's own published roster work and moves it to Done on submission", async () => {
  const teacher = viewer("faculty", "faculty"), student = viewer("student", "student");
  const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
    .format(new Date(Date.now() + 2 * 86_400_000)).replace(" ", "T");
  const id = await createAssignment(teacher, { offering: f.offering, title: `To-do ${randomUUID().slice(0, 8)}`, description: "Work.", deadline, marks: 10, file: null });
  const mine = async (who: Scope) => (await studentAssignmentSummaries(who)).find(row => row.id === id);
  assert.equal(await mine(student), undefined, "drafts stay off the to-do");
  await publishAssignment(teacher, id);
  assert.equal(dueGroup((await mine(student))!, new Date()), "week");
  // Denial paths: wrong role, a student off this roster, another college, and an ended membership see nothing.
  assert.deepEqual(await studentAssignmentSummaries(teacher), []);
  assert.equal(await mine(viewer("outsider", "student")), undefined);
  assert.equal(await mine(viewer("tenant", "student", f.otherInstitution)), undefined);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='student'", [f.institution, student.account]);
  try { assert.equal(await mine(student), undefined); }
  finally { await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'", [f.institution, student.account]); }
  await submitAssignment(student, id, randomUUID(), "Done.", null);
  assert.equal(dueGroup((await mine(student))!, new Date()), "done");
});
