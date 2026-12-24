// covers: AI-003, AI-015, SA-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { attendanceAnswer, isAttendanceQuestion } from "../lib/aura/attendance-answer";
import { capabilitiesFor } from "../lib/aura/capabilities";
import { routeMessage } from "../lib/aura/router";
import { db } from "../lib/db";
import { asked, askedLast, askedLater, nearMisses, nearMissesLast, nearMissesLater } from "./aura-attendance-questions";
import { classroom, type Classroom } from "./aura-attendance-support";

// Accuracy of "Can I miss this class?" on the wordings in aura-attendance-questions.ts, through the real router and PostgreSQL.
// A wording counts as right only when the intent, the subjects and every figure are right. No model is involved.
// `firstRun` is each batch before any correction for it (batch one after the fixture itself was corrected). Wordings still failing are listed in
// `stillWrong`, not removed. The third batch is the fairest estimate: it was written after the reader had been corrected on the other two.
const firstRun = { asked: "66 of 67", nearMisses: "25 of 25", askedLater: "26 of 32", nearMissesLater: "14 of 15", askedLast: "22 of 24", nearMissesLast: "9 of 12" };
const stillWrong: Record<keyof typeof firstRun, string[]> = { asked: [], nearMisses: [], askedLater: [], nearMissesLater: [], askedLast: [], nearMissesLast: [] };

const keys = ["SIG", "NET", "MATH", "DC", "DCL", "PE"];
let room: Classroom;
before(async () => {
  room = await classroom([
    { name: "Signals and Systems", present: 41, absent: 7, left: 19 }, { name: "Computer Networks", code: "BCS502", present: 36, absent: 4, left: 9 },
    { name: "Engineering Mathematics III", present: 30, absent: 10, left: 11 }, { name: "Digital Communication", present: 45, absent: 5, left: 10 },
    { name: "Digital Communication Lab", present: 9, absent: 1, left: 4 }, { name: "Power Electronics", present: 0, absent: 0, left: 15 }], { endsIn: 25 });
  for (const [o, at] of [[0, 540], [1, 600], [2, 660]]) await room.session(o, 1, "published", { at, length: 55 });
});
after(async () => { try { await room?.done(); } finally { await db.end(); } });

async function wrongAnswers(set: typeof asked) {
  const allowed = capabilitiesFor("student").map(item => item.name), wrong: string[] = [];
  for (const [question, expected] of set) {
    const route = routeMessage(question, allowed, await isAttendanceQuestion(room.student, question));
    if (route.kind !== "direct" || route.capability !== "check_attendance_plan") { wrong.push(`${question} -> not recognised (${route.kind}${route.kind === "direct" ? ` ${route.capability}` : ""})`); continue; }
    const answer = await attendanceAnswer(room.student, "q=1", question), text = [answer.summary, ...answer.items.flatMap(x => [x.title, x.detail]), ...answer.notes].join("\n");
    const subjects = answer.reading.subjects.map(id => keys[room.offerings.indexOf(id)]).sort().join(), want = (expected.subjects === "all" ? keys : expected.subjects).toSorted().join();
    const missing = expected.says.filter(part => !text.includes(part));
    if (answer.reading.intent !== expected.intent || subjects !== want || missing.length)
      wrong.push(`${question} -> ${answer.reading.intent} [${subjects}]${missing.length ? ` without ${missing.join(" | ")}` : ""}: ${answer.summary}`);
  }
  return wrong;
}
async function wronglyTaken(set: string[]) {
  const allowed = capabilitiesFor("student").map(item => item.name), wrong: string[] = [];
  for (const question of set) {
    const route = routeMessage(question, allowed, await isAttendanceQuestion(room.student, question));
    if (route.kind === "direct" && route.capability === "check_attendance_plan") wrong.push(question);
  }
  return wrong;
}

for (const [name, set, first, known] of [["first batch", asked, firstRun.asked, stillWrong.asked], ["second batch", askedLater, firstRun.askedLater, stillWrong.askedLater],
  ["third batch", askedLast, firstRun.askedLast, stillWrong.askedLast]] as const)
  test(`attendance questions in students' own words, ${name}: intent, subject and figures`, async () => {
    const wrong = await wrongAnswers(set);
    console.log(`${name}: ${set.length - wrong.length} of ${set.length} right (first run ${first})${wrong.length ? `\n${wrong.join("\n")}` : ""}`);
    assert.deepEqual(wrong.map(line => line.split(" -> ")[0]), known);
  });

for (const [name, set, first, known] of [["first batch", nearMisses, firstRun.nearMisses, stillWrong.nearMisses], ["second batch", nearMissesLater, firstRun.nearMissesLater, stillWrong.nearMissesLater],
  ["third batch", nearMissesLast, firstRun.nearMissesLast, stillWrong.nearMissesLast]] as const)
  test(`wordings that only look like attendance questions are left alone, ${name}`, async () => {
    const wrong = await wronglyTaken(set);
    console.log(`near-misses, ${name}: ${set.length - wrong.length} of ${set.length} left alone (first run ${first})${wrong.length ? `\n${wrong.join("\n")}` : ""}`);
    assert.deepEqual(wrong, known);
  });

test("the evaluation set keeps its size", () => {
  assert.ok(asked.length >= 60 && nearMisses.length >= 20, "wordings are never removed because they fail");
  assert.equal(new Set([...asked, ...askedLater, ...askedLast].map(([q]) => q)).size, asked.length + askedLater.length + askedLast.length);
});
