// covers: AI-003, AI-015, SA-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { attendanceAnswer, isAttendanceQuestion } from "../lib/aura/attendance-answer";
import { attendanceQuestion } from "../lib/aura/attendance-question";
import { capabilitiesFor } from "../lib/aura/capabilities";
import { routeMessage } from "../lib/aura/router";
import { db } from "../lib/db";
import { asked, askedAmounts, askedAmountsLater, askedLast, askedLater, askedSpans, nearMisses, nearMissesLast, nearMissesLater } from "./aura-attendance-questions";
import { classroom, type Classroom } from "./aura-attendance-support";

// Accuracy of "Can I miss this class?" on the wordings in aura-attendance-questions.ts, through the real router and PostgreSQL.
// A wording counts as right only when the intent, the subjects and every figure are right. No model is involved.
// `firstRun` is each batch before any correction for it (batch one after the fixture itself was corrected). Wordings still failing are listed in
// `stillWrong`, not removed. The third batch is the fairest estimate: it was written after the reader had been corrected on the other two.
const firstRun = { asked: "66 of 67", nearMisses: "25 of 25", askedLater: "26 of 32", nearMissesLater: "14 of 15", askedLast: "22 of 24", nearMissesLast: "9 of 12",
  askedAmounts: "19 of 20", askedAmountsLater: "33 of 35", askedSpans: "26 of 28" };
const stillWrong: Record<keyof typeof firstRun, string[]> = { asked: [], nearMisses: [], askedLater: [], nearMissesLater: [], askedLast: [], nearMissesLast: [], askedAmounts: [], askedSpans: [], askedAmountsLater: ["is it ok if i never go to maths again this sem", "chuck networks for the remaining term ok?"] };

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
  ["third batch", askedLast, firstRun.askedLast, stillWrong.askedLast], ["how many and which dates", askedAmounts, firstRun.askedAmounts, stillWrong.askedAmounts],
  ["how many and which dates, unseen", askedAmountsLater, firstRun.askedAmountsLater, stillWrong.askedAmountsLater],
  ["length elsewhere, joined days and shared numbers", askedSpans, firstRun.askedSpans, stillWrong.askedSpans]] as const)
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

// 150 wordings by a writer who had not seen the reader, about more than one class of Computer Networks. Before the correction 80 of them were
// answered for the wrong number of classes, nearly always just one; on the first run after it, 3 were, one of them for too few.
test("a question about several classes is counted in full or asked back, never answered for fewer", async () => {
  const rows = JSON.parse(readFileSync(new URL("aura-attendance-amounts.json", import.meta.url), "utf8")) as [string, "count" | "all" | "unclear" | "several", number | null][];
  const allowed = capabilitiesFor("student").map(item => item.name), wrong: string[] = [], tally = { counted: 0, "asked back": 0, "how many in all": 0, "not taken": 0 };
  assert.equal(rows.length, 150);
  for (const [question, kind, n] of rows) {
    const route = routeMessage(question, allowed, await isAttendanceQuestion(room.student, question));
    if (route.kind !== "direct" || route.capability !== "check_attendance_plan") { tally["not taken"]++; continue; }
    const answer = await attendanceAnswer(room.student, "q=1", question), text = [answer.summary, ...answer.items.map(x => `${x.title} ${x.detail}`)].join("\n");
    if (text.includes("not sure which classes")) { tally["asked back"]++; continue; }
    if (answer.reading.intent === "spare") { tally["how many in all"]++; continue; }
    tally.counted++;
    // A day or week that was understood is counted from the timetable, which depends on the date this test runs.
    if (["day", "weekday", "week"].includes(attendanceQuestion(question)!.when?.kind ?? "")) continue;
    // Networks stands at 36 of 40 with 10 classes left, so "36 of 43" is an answer about missing 3.
    const missed = /36 of (\d+)/g[Symbol.matchAll](text), most = Math.max(0, ...[...missed].map(m => Number(m[1]) - 40));
    if (kind === "count" && most !== n || kind === "all" && most !== 10 || (kind === "unclear" || kind === "several" && !text.includes("Signals")) && most > 0) wrong.push(`${question} -> ${answer.summary}`);
  }
  console.log("150 unseen wordings about several classes:", tally);
  assert.deepEqual(wrong, []);
});

test("the evaluation set keeps its size", () => {
  assert.ok(asked.length >= 60 && nearMisses.length >= 20, "wordings are never removed because they fail");
  assert.equal(new Set([...asked, ...askedLater, ...askedLast, ...askedAmounts, ...askedAmountsLater, ...askedSpans].map(([q]) => q)).size, asked.length + askedLater.length + askedLast.length + askedAmounts.length + askedAmountsLater.length + askedSpans.length);
});
