// covers: FC-005
import assert from "node:assert/strict";
import { test } from "node:test";
import { nextWaiting } from "../app/attendance/next-waiting";
import { confirmation, countMarks, countWords, exceptions, fullMarks, inRollOrder, parseRollEntry, pickClass, readMarks, rollNumber, rollSheetHref, sameMarks, settleKept } from "../lib/roll-entry";

const person = (student: string, name: string, usn: string | null = null) => ({ student, name, usn });
// A fictional class: roll numbers 1 to 60, one student who came from another college year (the same last digits), one lateral entry, one without a USN.
const sixty = Array.from({ length: 60 }, (_, i) => person(`s${i + 1}`, `Student ${i + 1}`, `4XX25EE${String(i + 1).padStart(3, "0")}`));
const repeat = person("r4", "Repeat Four", "4XX24EE004"), lateral = person("l1", "Lateral One", "4XX25EE401"), none = person("n", "No Number");
const read = (text: string, list = [...sixty, lateral, none]) => parseRollEntry(text, list);

test("many ways of writing the same roll numbers mark the same students", () => {
  for (const text of ["4, 17, 23", "4,17,23", "4 17 23", "4.17.23", " 4 ;17/ 23 ", "004 017 023", "04\n17\n23", "4, 17 and 23", "4,,17,,,23,", "4، 17، 23",
    "４，１７，２３", "೪, ೧೭, ೨೩", "४ १७ २३", "EE004 ee017 25EE023", "4XX25EE004, 4xx25ee017 4XX25EE023", "EE-004, EE-017, EE-023"]) {
    assert.deepEqual(read(text), { matched: ["s4", "s17", "s23"], problems: [], rest: [] }, text);
  }
  assert.deepEqual(read("23 4 4 004"), { matched: ["s23", "s4"], problems: [], rest: [] }, "each student once, in the order typed");
  assert.deepEqual(read("401").matched, ["l1"]);
  for (const empty of ["", "  ", ",", " . , "]) assert.deepEqual(read(empty), { matched: [], problems: [], rest: [] });
});

test("a number that is unknown, fits several students or could be a range is named, never guessed", () => {
  const unknown = read("4, 99, 0");
  assert.deepEqual(unknown.matched, ["s4"], "the certain ones are still marked");
  assert.deepEqual(unknown.rest, ["99", "0"]);
  assert.equal(unknown.problems[0], "No student in this class has roll number 99. Correct it or remove it.");
  const two = read("4 17", [...sixty, repeat]);
  assert.deepEqual([two.matched, two.rest], [["s17"], ["4"]]);
  assert.equal(two.problems[0], "4 fits 2 students: Student 4 (4XX25EE004), Repeat Four (4XX24EE004). Tap the right one in the list.");
  assert.deepEqual(read("24EE004", [...sixty, repeat]).matched, ["r4"], "more of the USN tells them apart");
  for (const range of ["4-7", "4 - 7", "4–7", "4 to 7", "4to7"]) {
    assert.deepEqual(read(range).matched, []);
    assert.match(read(range).problems[0], /can mean two numbers or all between them/);
  }
  // 7 is not 17 or 27, and a long run of digits must end a USN.
  assert.deepEqual(read("7").matched, ["s7"]);
  assert.deepEqual(read("41723").matched, []);
  assert.match(read("E").problems[0] ?? "", /No student/);
  assert.match(parseRollEntry("4", Array.from({ length: 6 }, (_, i) => person(`x${i}`, `X ${i}`, `4XX2${i}EE004`))).problems[0], /fits 6 students\. Type more of the USN/);
  assert.deepEqual(parseRollEntry("1", [none]).matched, [], "a student without a USN is never matched by number");
});

test("roll numbers, register order and counts", () => {
  assert.deepEqual(["4XX25EE004", "4XX25EE401", "25007", "17", "", null, "EEABC"].map(rollNumber), [4, 401, 7, 17, null, null, null]);
  assert.deepEqual(inRollOrder([none, lateral, sixty[9], repeat, sixty[3], person("a", "Another")]).map(s => s.student), ["r4", "s4", "s10", "l1", "a", "n"]);
  const marks = fullMarks(sixty, { s4: "absent", s17: "absent", s23: "late", gone: "absent" });
  assert.deepEqual(countMarks(marks), { present: 57, absent: 2, late: 1 });
  assert.equal(countWords(countMarks(marks)), "57 present, 2 absent, 1 late");
  assert.equal(countWords(countMarks(fullMarks(sixty, {}))), "60 present, 0 absent");
  assert.equal(confirmation(countMarks(marks)), "57.2.1");
  assert.deepEqual(exceptions(marks), { s4: "absent", s17: "absent", s23: "late" });
  assert.ok(sameMarks(marks, { ...marks }) && !sameMarks(marks, { ...marks, s1: "absent" }) && !sameMarks(marks, exceptions(marks)));
});

test("unsent marks on a phone come back, are forgotten once saved, and never cover a newer record", () => {
  const list = sixty.slice(0, 5), empty = fullMarks(list, {}), mine = { s4: "absent" as const, gone: "absent" as const };
  assert.deepEqual(settleKept({ revision: 1, marks: mine }, { revision: 1, marks: empty }), { action: "restore", marks: fullMarks(list, { s4: "absent" }) });
  assert.equal(settleKept({ revision: 1, marks: mine }, { revision: 2, marks: fullMarks(list, { s4: "absent" }) }).action, "forget", "the save's answer was lost");
  assert.equal(settleKept({ revision: 1, marks: mine }, { revision: 2, marks: fullMarks(list, { s2: "absent" }) }).action, "ask", "another device saved other marks");
  assert.equal(settleKept({ revision: 1, marks: mine }, { revision: 2, marks: empty }).action, "ask", "the class was changed");
  assert.equal(settleKept({ revision: 2, marks: {}, reason: "" }, { revision: 2, marks: empty }).action, "forget");
  assert.equal(settleKept({ revision: 2, marks: {}, reason: "Late bus" }, { revision: 2, marks: empty }).action, "restore", "a half-written correction keeps its reason");
});

test("the plain form reads the same marks with and without JavaScript", () => {
  const form = new FormData();
  for (const s of ["a", "b", "c", "d", "e"]) form.append("roll", s);
  form.append("absent", "b"); form.set("mark:b", "late");
  form.set("mark:c", "late"); form.set("manual:c", "on");
  form.set("mark:d", "late");
  form.set("mark:e", "expelled");
  form.append("absent", "stranger");
  assert.deepEqual(readMarks(form), { a: "present", b: "absent", c: "late-manual", d: "late", e: "present" });
  assert.deepEqual(readMarks(new FormData()), {});
});

test("take attendance opens a class by itself only when there is no doubt", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 28, 4, minute));
  const c = (id: string, start: number, finish: number) => ({ id, start: at(start), finish: at(finish) });
  const early = c("early", 0, 20), live = c("live", 20, 50), beside = c("beside", 20, 50);
  assert.equal(pickClass([early, live], at(30))?.id, "live");
  assert.equal(pickClass([early], at(30))?.id, "early");
  assert.equal(pickClass([live, beside, early], at(30)), null);
  assert.equal(pickClass([early, live], at(55)), null);
  assert.equal(pickClass([early, live], at(20))?.id, "live", "a class is on from its first minute and over at its last");
  assert.equal(pickClass([], at(30)), null);
  assert.equal(rollSheetHref({ institution: "i" }), "/attendance/take?institution=i&role=faculty");
  assert.equal(rollSheetHref({ institution: "i" }, "s"), "/attendance/take?institution=i&role=faculty&session=s");
});

test("after saving, only a class that runs now is called the next one; one that is over is named with its day", () => {
  // Tuesday 29 December 2026, 11:00 in the morning in India.
  const now = new Date("2026-12-29T05:30:00Z"), at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
  const waits = (id: string, hours: number) => ({ id, course: "Signals", section: "EEE A", start: at(hours), finish: at(hours + 1) });
  const next = (...list: ReturnType<typeof waits>[]) => { const n = nextWaiting({ institution: "i" }, list, "done", now, "Asia/Kolkata"); return n && `${n.lead}${n.label} +${n.more}`.replaceAll("\u202f", " "); };
  assert.match(next(waits("done", -2), waits("old", -26), waits("on", -0.5))!, /^Next class: Signals · EEE A, today 10:30 am \+1$/i);
  assert.match(next(waits("done", 0), waits("early", -2), waits("old", -26))!, /^Still to take: Signals · EEE A, today 9:00 am \+1$/i);
  assert.match(next(waits("old", -25), waits("older", -49))!, /^Still to take: Signals · EEE A, Mon,? 28 Dec,? (at )?10:00 am \+1$/i);
  assert.equal(next(waits("done", 0)), null);
});

test("a long name is never broken inside a word on a phone's half-wide tile", async () => {
  const { nameRoom } = await import("../lib/roll-entry"), { readFileSync } = await import("node:fs");
  const room = (name: string) => nameRoom({ student: "x", name, usn: "4FC26EE001" });
  assert.deepEqual(["Asha Rao", "Chandrashekar K", "Venkateshwara M", "Asha Balasubramanian", "Venkataramanaswamy Fictional", "Mohammed Abdul Rahman Khan"].map(room), [undefined, "small", "small", "small", "row", undefined]);
  assert.equal(room(""), undefined, "without a name the USN stands there");
  // A phone of 360 px, a tile of two in a row: 16 px of page on each side, 6 between, borders of 2, the number and 6 px on each side of the name. A letter is about 0.55 of its size wide.
  const css = readFileSync("app/attendance/roll-sheet.module.css", "utf8"), number = Number(/\.tile \{[^}]*grid-template-columns: ([\d.]+)rem/.exec(css)![1]) * 16, text = (360 - 32 - 6) / 2 - 4 - number - 12;
  assert.ok(12 * 14 * .55 <= text && 15 * 12 * .55 <= text, `${text} px for a name`);
  assert.match(css, /\.roll > li:has\(\.who\[data-room="row"\]\) \{ grid-column: 1 \/ -1; \}/);
});
