// covers: SA-007, SA-008, SA-016, DH-009, LE-018
import "../scripts/environment";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { academicSnapshot } from "../lib/academic-snapshot";
import { attendancePercentage, attendanceShare, meetsMinimum } from "../lib/attendance-math";
import { attendanceAnswer } from "../lib/aura/attendance-answer";
import { db } from "../lib/db";
import { sectionCompliance, thresholdScenario } from "../lib/department";
import { attendanceEligibility, decidePolicy, draftPolicy } from "../lib/policies";
import type { Scope } from "../lib/scope";
import { eligibilityCourses, ownEligibility } from "../lib/see-eligibility";
import { demoEmail } from "../scripts/fixtures";
import { classroom, tz, type Classroom } from "./aura-attendance-support";

// PR-016: 147 of 173 classes is 84.97%. It is below 85%, so no page may write it as 85, and no page may count it as enough.
let room: Classroom;
const title = `Figure policy ${randomUUID().slice(0, 8)}`;
let policy = "";
const staff = async (role: Scope["role"]): Promise<Scope> =>
  ({ account: (await room.owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(role)])).rows[0].id, role, institution: room.institution });
before(async () => { room = await classroom([{ name: "Signals and Systems", present: 147, absent: 26 }]); });
after(async () => {
  try {
    await room.owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id::text=$2)", [room.institution, policy]);
    await room.owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id::text=$2", [room.institution, policy]);
    await room.owner.query("DELETE FROM policy WHERE institution_id=$1 AND id::text=$2", [room.institution, policy]);
  } finally { await room?.done(); await db.end(); }
});

test("the written percentage reaches a minimum exactly when the counts do, for every count up to 300 and every minimum", () => {
  assert.equal(attendancePercentage(147, 173), "84.9");
  assert.equal(attendancePercentage(17, 20), "85.0");
  assert.equal(attendancePercentage(1999, 2000), "99.9", "never 100% with an absence");
  assert.equal(attendancePercentage(2, 3), "66.7", "otherwise rounded as usual");
  assert.equal(attendancePercentage(0, 0), null);
  for (let recorded = 1; recorded <= 300; recorded++) for (let present = 0; present <= recorded; present++) {
    const shown = attendanceShare(present, recorded)!, exact = 100 * present / recorded;
    if (Math.abs(shown - exact) > 0.1) assert.fail(`${present} of ${recorded} is written ${shown}`);
    // Only the whole percents beside the figure can tell the two apart.
    for (const minimum of [Math.floor(exact), Math.ceil(exact)]) if (shown >= minimum !== meetsMinimum(present, recorded, minimum)) assert.fail(`${present} of ${recorded} is written ${shown} against ${minimum}`);
  }
});

test("the student's pages, eligibility, the HOD's report, the principal's scenario and AURA all say 84.9 and below 85", async () => {
  const offering = room.offerings[0], hod = await staff("hod"), principal = await staff("principal");
  const own = (await ownEligibility(room.student)).find(c => c.offering_id === offering)!.rows[0];
  assert.equal(own.attendance_percent, 84.9);
  assert.doesNotMatch(own.reason, /is 85%/);
  assert.equal((await eligibilityCourses(hod)).find(c => c.offering_id === offering)!.rows[0].attendance_percent, 84.9);
  assert.equal((await academicSnapshot(room.student, tz))!.subjects[0].percent, "84.9");
  const said = await attendanceAnswer(room.student, "institution=x&role=student", "how much attendance is required");
  assert.match(said.items.map(item => `${item.title} ${item.detail}`).join("\n"), /147 of 173, 84\.9%/);

  ({ policy } = await draftPolicy(await staff("admin"), { kind: "attendance", title, audience: "students", body: "Fictional", threshold: 85 }));
  await decidePolicy(principal, { policy, version: 1, decision: "approve", reason: "Adopted" });
  const row = (await attendanceEligibility(room.student))!.rows.find(r => r.offering_id === offering)!;
  assert.deepEqual([row.percent, row.threshold, row.eligible], ["84.9", 85, true], "the policy page's own answer is as it was: whether it should follow exam eligibility is a decision for the founder");
  assert.equal((await sectionCompliance(hod)).find(c => c.offering === offering)!.below, 1);
  assert.equal((await thresholdScenario(principal, 85))!.find(r => r.section === `AURA ${room.tag}`)!.below_proposed, 1);
});

test("no page, export or agent works out an attendance percentage of its own", () => {
  const files = ["app", "lib"].flatMap(root => (readdirSync(root, { recursive: true }) as string[]).filter(f => /\.tsx?$/.test(f)).map(f => join(root, f)));
  // Certificates belong to another lane (docs/operation-nexus-ascension/PROBLEM_REGISTRY.md, PR-024).
  const own = files.filter(f => !["lib/attendance-math.ts", "lib/certificates.ts"].includes(f)).flatMap(f => readFileSync(f, "utf8").split("\n")
    .filter(line => /(Math\.round|toFixed|round\()/.test(line) && /present\s*\/\s*[\w.]*(recorded|marked|counted)/i.test(line)).map(line => `${f}: ${line.trim().slice(0, 120)}`));
  assert.deepEqual(own, []);
});
