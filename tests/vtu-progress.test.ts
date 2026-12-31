// covers: a student's own results: later tries, subjects to clear, the next year by VTU's 2022 regulations, and marks after a revaluation
import "../scripts/environment";
import "./support/css-names";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkflowError } from "../lib/assignments";
import { parts } from "../lib/data-copy";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { collegeDay } from "../lib/time-format";
import { countedOnce, countingTry, failedPart, FIRST_YEAR_CREDIT_LIMIT, gains, openBacklogs, yearSteps, type Subject } from "../lib/vtu-progress";
import { myResults, removeResultEntry, saveChangedMarks, saveResultEntry, saveResultTry, saveReviewDate } from "../lib/vtu-results";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

type Marks = [internal: number, exam: number | null];
const pass: Marks = [30, 30], exam: Marks = [30, 10], short: Marks = [15, null], away: Marks = [30, null];
const subject = (semester: number, course_code: string, credits: number, ...tries: Marks[]): Subject => ({ id: `${semester}-${course_code}`, semester, course_code, course_name: null, credits,
  tries: tries.map(([internal_marks, external_marks], n) => ({ id: `${semester}-${course_code}-${n + 1}`, attempt: n + 1, internal_marks, external_marks, review_by: null })) });
/** `credits` to clear in one semester, as subjects of at most 4 credits. */
const failing = (semester: number, credits: number, marks: Marks = exam, tag = "F") => Array.from({ length: Math.ceil(credits / 4) }, (_, n) => subject(semester, `${tag}${semester}${n}`, Math.min(4, credits - 4 * n), marks));

test("the part that failed", () => {
  const table: [Marks, ReturnType<typeof failedPart>][] = [[[19, 50], "internal"], [[19, null], "internal"], [[20, null], "absent"], [[20, 17], "exam"], [[50, 17], "exam"], [[20, 18], "total"], [[20, 19], "total"], [[20, 20], null], [[22, 18], null]];
  for (const [marks, part] of table) assert.equal(failedPart(...marks), part, String(marks));
});

test("subjects to clear: what to do, tries, and a later pass", () => {
  const [b] = openBacklogs([subject(1, "ZZ101", 4, [30, 10], [30, null])]);
  assert.deepEqual([b.failed, b.tries, b.examTries, b.lastAttempt, b.next], ["absent", 2, 2, 2, "Your internal marks of 30 stay. You need at least 18 of 50 in the exam."], "the newest try speaks; an absence is a try");
  assert.match(openBacklogs([subject(1, "ZZ101", 4, [20, 5])])[0].next, /at least 20 of 50 in the exam/, "40 in all, not only 18");
  const [i] = openBacklogs([subject(1, "ZZ101", 4, short)]);
  assert.deepEqual([i.failed, i.tries, i.examTries], ["internal", 1, 0], "no exam could be written, so it is no try of the exam");
  assert.match(i.next, /Take the subject again and get at least 20 of 50 in internal marks/);
  assert.deepEqual(openBacklogs([subject(1, "ZZ101", 4, exam, pass)]), [], "a later try clears it");
  assert.deepEqual(openBacklogs([subject(1, "ZZ101", 4, pass, exam)]), [], "a first try passed after a revaluation stays passed");
  assert.equal(openBacklogs([subject(1, "ZZ101", 4, exam), subject(1, "ZZ102", 4, pass)]).length, 1, "another code clears nothing");
  // The code typed again under the semester in which it was written again.
  assert.deepEqual(openBacklogs([subject(1, "ZZ101", 4, exam), subject(3, "ZZ101", 4, pass)]), []);
  const twice = openBacklogs([subject(1, "ZZ101", 4, exam), subject(3, "ZZ101", 4, away)]);
  assert.deepEqual(twice.map(x => [x.semester, x.tries, x.failed]), [[1, 2, "absent"]], "one subject, once on the list, of its first semester");
  assert.deepEqual(countingTry(subject(1, "ZZ101", 4, exam, [30, 25], [30, 40]).tries).attempt, 2, "the try that passed gives the grade");
});

test("to the 2nd year: more than 16 credits of F or DX in semesters 1 and 2 stop it (22OB 6.4(1)(a))", () => {
  const second = (...subjects: Subject[]) => { const s = yearSteps(subjects).find(x => x.year === 2)!; return [s.answer, s.credits]; };
  const ok = [subject(1, "ZA", 4, pass), subject(2, "ZB", 4, pass)];
  assert.equal(FIRST_YEAR_CREDIT_LIMIT, 16);
  assert.deepEqual(second(...ok), ["yes", 0]);
  assert.deepEqual(second(...ok, ...failing(1, 16)), ["yes", 16], "16 is not more than 16");
  assert.deepEqual(second(...ok, ...failing(1, 12), ...failing(2, 5)), ["no", 17], "both semesters count together");
  assert.deepEqual(second(...ok, subject(1, "ZH", 0.5, exam), ...failing(2, 16)), ["no", 16.5]);
  assert.deepEqual(second(...ok, ...failing(1, 16), subject(2, "ZERO", 0, exam)), ["yes", 16], "a subject without credits is not counted (22OB 2.23)");
  assert.equal(openBacklogs([...ok, subject(2, "ZERO", 0, exam)]).length, 1, "but it is still to clear");
  assert.deepEqual(second(...ok, ...failing(1, 20, short)), ["no", 20], "DX counts");
  assert.deepEqual(second(...ok, ...failing(1, 4, short)), ["ask", 4], "a subject to repeat for its internal marks is not settled by the words");
  assert.deepEqual(second(...ok, ...failing(1, 12), ...failing(2, 8, away)), ["ask", 20], "the clause does not name an absence");
  assert.deepEqual(second(...ok, ...failing(1, 20), ...failing(2, 8, away)), ["no", 28], "enough without the absences");
  assert.match(yearSteps([...ok, ...failing(1, 20), ...failing(2, 8, away)])[0].why, /20 credits to clear in semesters 1 and 2\. The limit is 16\. 8 more, where you were absent, are not in this count\.$/);
  assert.deepEqual(second(ok[0]), ["more", 0], "semester 2 is not typed yet");
  assert.deepEqual(second(ok[0], ...failing(1, 20)), ["no", 20], "already too many");
  assert.deepEqual(second(...ok, subject(1, "ZC", 20, exam, pass)), ["yes", 0], "cleared credits are gone");
});

test("to the 3rd and 4th year, the edges of the years, and lateral entry", () => {
  const years = (...subjects: Subject[]) => yearSteps(subjects).map(s => `${s.year} ${s.answer}`);
  const first = [subject(1, "ZA", 4, pass), subject(2, "ZB", 4, pass)];
  assert.deepEqual(years(), []);
  assert.deepEqual(years(...first), ["2 yes", "4 yes"]);
  assert.deepEqual(years(...first, ...failing(1, 20)), ["2 no", "4 no"], "no yes to the 3rd year beside a no to the 2nd");
  assert.deepEqual(years(...first, subject(3, "ZC", 4, pass)), ["3 yes", "4 yes"], "the 2nd year is behind");
  assert.deepEqual(years(...first, ...failing(3, 20), ...failing(4, 20)), ["3 yes", "4 yes"], "no limit from semester 3 on (22OB 6.4(3)(a))");
  assert.deepEqual(years(...first, ...failing(4, 4, short)), ["3 yes", "4 yes"], "too few internal marks: forward, and get them next semester (22OB 6.4(2))");
  assert.deepEqual(years(...first, ...failing(4, 4, away)), ["3 ask", "4 yes"]);
  assert.deepEqual(years(...first, subject(2, "ZD", 1, exam), subject(5, "ZE", 4, pass)), ["4 no"], "one first-year subject stops semester 7 (22OB 6.4(4))");
  assert.deepEqual(years(...first, subject(2, "ZD", 1, away), subject(6, "ZE", 4, pass)), ["4 no"]);
  assert.deepEqual(years(...first, subject(2, "ZD", 0, exam), subject(6, "ZE", 4, pass)), ["4 yes"]);
  assert.deepEqual(years(...first, subject(7, "ZE", 4, exam)), [], "nothing after semester 7");
  assert.deepEqual(years(subject(1, "ZA", 4, pass), subject(5, "ZE", 4, pass)), ["4 more"]);
  // Joined in semester 3: no first-year subject. The 2nd year's limit is not asked, and what the text does not say is not claimed.
  assert.deepEqual(years(...failing(3, 20)), ["3 yes", "4 ask"]);
  assert.match(yearSteps(failing(3, 20)).at(-1)!.why, /joined in semester 3 \(lateral entry\)/);
});

test("what more exam marks change", () => {
  const all = [{ id: "a", course_code: "ZA", passed: false, semester: 1, credits: 4, internal_marks: 30, points: 0 }, { id: "b", course_code: "ZB", passed: true, semester: 1, credits: 4, internal_marks: 40, points: 8 }, { id: "c", course_code: "ZC", passed: true, semester: 2, credits: 8, internal_marks: 40, points: 6 }];
  // The same subject typed again under a later semester and passed there: a CGPA counts it once, with the pass.
  const again = { id: "d", course_code: "ZA", passed: true, semester: 2, credits: 4, internal_marks: 40, points: 9 };
  assert.deepEqual(countedOnce([...all, again]).map(r => r.id), ["b", "c", "d"]);
  assert.deepEqual(countedOnce([{ ...again, semester: 1 }, { ...again, id: "e", semester: 3, passed: false }]).map(r => r.id), ["d"], "a pass is never undone by a later row");
  assert.deepEqual(countedOnce([{ ...all[0] }, { ...all[0], id: "f", semester: 3 }]).map(r => r.id), ["f"], "none passed: the newest");
  assert.deepEqual(gains(all, "a", 15).slice(0, 2), [{ more: 3, exam: 18, total: 48, letter: "P", passed: true, sgpa: 6, cgpa: 6 }, { more: 5, exam: 20, total: 50, letter: "C", passed: true, sgpa: 6.5, cgpa: 6.25 }]);
  assert.deepEqual(gains(all, "a", 15).map(g => g.letter), ["P", "C", "B", "B+", "A", "A+"], "O needs 60 of 50");
  assert.deepEqual([gains(all, "a", null), gains(all, "a", 50), gains(all, "x", 10), gains([{ ...all[0], internal_marks: 19 }], "a", 30)], [[], [], [], []], "absent, full marks, unknown, too few internal marks");
  assert.deepEqual(gains([{ ...all[0], credits: 0 }], "a", 15)[0].sgpa, null, "a subject without credits has no SGPA to change");
});

test("the page says who decides, names the regulation, and gives no fee and no unconfirmed way", async () => {
  const { AfterResults, Backlogs, NextYear, ReviewDates } = await import("../app/results/progress");
  const list = [subject(1, "ZZ101", 4, exam), subject(2, "ZZ201", 4, pass)], draw = (part: ReturnType<typeof createElement>) => renderToStaticMarkup(part);
  const me = { institution: "i", account: "a", role: "student" } as Scope;
  const year = draw(createElement(NextYear, { steps: yearSteps(list), subjects: 2 }));
  assert.match(year, /VTU decides/); assert.match(year, /22OB 6\.4\(1\)\(a\)/); assert.match(year, /exam section confirms/);
  assert.equal(draw(createElement(NextYear, { steps: [], subjects: 0 })), "");
  const clear = draw(createElement(Backlogs, { items: openBacklogs(list), current: me }));
  assert.match(clear, /ZZ101/); assert.match(clear, /Save try 2/); assert.doesNotMatch(clear, /ZZ201/);
  const course = (s: Subject) => { const { id: try_id, ...now } = countingTry(s.tries); return { ...s, ...now, try_id, review_by: collegeDay() }; };
  const data = { semesters: list.map(s => ({ semester: s.semester, courses: [course(s)], sgpa: 0, credits: 4, failed: 0 })), overall: null, backlogs: [], years: [] };
  const later = draw(createElement(AfterResults, { data, current: me, chosen: "1-ZZ101" }));
  assert.match(later, /photocopy/); assert.match(later, /8 marks/); assert.match(later, /5 November 2026/);
  assert.doesNotMatch(later, /challenge|\bRs\b|₹|rupee/i);
  assert.match(draw(createElement(ReviewDates, { data })), /ZZ101 .*\(today\)/);
  assert.doesNotMatch(draw(createElement(AfterResults, { data, current: me, chosen: "someone-else" })), /goes up|go up by/, "an unknown subject shows nothing");
});

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), id = new Map<string, string>();
const as = (alias: string, role: Scope["role"] = "student", institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const clean = () => owner.query("DELETE FROM student_result_entry WHERE student_id=ANY($1)", [[id.get("student"), id.get("outsider")]]);
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "hod", "admin", "principal", "tenant"]) id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  await clean();
});
after(async () => { await clean(); await Promise.all([owner.end(), db.end()]); });

test("a second try is kept beside the first, once, and clears the subject", async () => {
  const me = as("student"), entry = await saveResultEntry(me, { semester: "1", course_code: "ZZ101", credits: "4", internal_marks: "30", external_marks: "10" });
  await saveResultEntry(me, { semester: "1", course_code: "ZZ102", credits: "4", internal_marks: "40", external_marks: "40" });
  const second = { entry, attempt: "2", internal_marks: "30", external_marks: "12" };
  const [a, b] = await Promise.all([saveResultTry(me, second), saveResultTry(me, second)]);
  assert.equal(a, b, "a double press is one try");
  await assert.rejects(saveResultTry(me, { ...second, external_marks: "40" }), /Your tries changed/, "an old page");
  await assert.rejects(saveResultTry(me, { ...second, attempt: "4" }), /Your tries changed/);
  let mine = (await myResults(me))!;
  assert.deepEqual([mine.semesters[0].sgpa, mine.backlogs.map(x => [x.course_code, x.tries, x.external_marks])], [4.5, [["ZZ101", 2, 12]]]);
  const third = await saveResultTry(me, { entry, attempt: "3", internal_marks: "30", external_marks: "30" });
  mine = (await myResults(me))!;
  const course = mine.semesters[0].courses[0];
  assert.deepEqual([course.tries.map(t => t.external_marks), course.attempt, course.letter, mine.semesters[0].sgpa, mine.backlogs], [[10, 12, 30], 3, "B+", 8, []], "every try is kept and the pass counts");
  await assert.rejects(saveResultTry(me, { entry, attempt: "4", internal_marks: "30", external_marks: "40" }), /already passed/);
  // Saving the subject again, as before, replaces its first try only.
  assert.equal(await saveResultEntry(me, { semester: "1", course_code: "ZZ101", credits: "4", internal_marks: "30", external_marks: "11" }), entry);
  assert.deepEqual((await myResults(me))!.semesters[0].courses[0].tries.map(t => t.external_marks), [11, 12, 30]);
  const copy = await db.query<{ Code: string; Try: number }>(parts.find(p => p.title === "University results you entered")!.sql, [me.institution, me.account]);
  assert.deepEqual(copy.rows.map(r => [r.Code, r.Try]), [["ZZ101", 1], ["ZZ101", 2], ["ZZ101", 3], ["ZZ102", 1]], "every try is in the person's own data copy");

  // The form without tries, used under a later semester: the CGPA counts the subject once, with the pass.
  const failed = await saveResultEntry(me, { semester: "1", course_code: "ZZ105", credits: "4", internal_marks: "30", external_marks: "5" });
  const before = (await myResults(me))!.overall!;
  const later = await saveResultEntry(me, { semester: "2", course_code: "ZZ105", credits: "4", internal_marks: "40", external_marks: "50" });
  const now = (await myResults(me))!.overall!;
  assert.deepEqual([before.credits, before.cgpa, now.credits, now.cgpa], [12, 5.33, 12, 8.67]);
  for (const one of [later, failed]) await removeResultEntry(me, { entry: one });
  await assert.rejects(saveResultEntry(me, { semester: "2", course_code: "ZZ106", credits: "4", internal_marks: "30", external_marks: "30", absent: "yes" }), /ticked that you were absent/);

  // Nobody else: another student, other roles, another college, and a student of another college.
  const other = as("outsider");
  for (const run of [() => saveResultTry(other, { ...second, attempt: "4" }), () => saveReviewDate(other, { result: third, last_day: collegeDay() }), () => saveChangedMarks(other, { result: third, external_marks: "50" }), () => removeResultEntry(other, { entry: third }),
    () => saveChangedMarks({ ...me, institution: f.otherInstitution }, { result: third, external_marks: "50" }), () => saveReviewDate(as("tenant", "student", f.otherInstitution), { result: entry })])
    await assert.rejects(run(), (e: Error) => e instanceof WorkflowError);
  for (const role of ["faculty", "hod", "admin", "principal"] as const) {
    assert.equal(await myResults(as(role, role)), null);
    await assert.rejects(saveResultTry(as(role, role), { ...second, attempt: "4" }), /Only students/);
  }
  assert.deepEqual((await myResults(other))!.semesters, []);
  await removeResultEntry(me, { entry: third });
  assert.deepEqual((await myResults(me))!.backlogs.map(x => x.tries), [2], "one try is taken away, the others stay");
  await removeResultEntry(me, { entry });
  assert.equal((await owner.query("SELECT 1 FROM student_result_attempt WHERE entry_id=$1", [entry])).rowCount, 0, "a subject goes with its tries");
});

test("a last date and new marks go to the try they were typed for", async () => {
  await clean();
  const me = as("student"), entry = await saveResultEntry(me, { semester: "1", course_code: "ZZ103", credits: "4", internal_marks: "30", external_marks: "10" });
  const second = await saveResultTry(me, { entry, attempt: "2", internal_marks: "30", external_marks: "16" });
  await saveReviewDate(me, { result: second, last_day: collegeDay() });
  const [c] = (await myResults(me))!.semesters[0].courses;
  assert.deepEqual([c.try_id, c.review_by, c.tries[0].review_by], [second, collegeDay(), null]);
  await assert.rejects(saveReviewDate(me, { result: second, last_day: "2020-01-01" }), /today or a later day/);
  await saveReviewDate(me, { result: second });
  await saveChangedMarks(me, { result: second, external_marks: "19" });
  const after = (await myResults(me))!;
  assert.deepEqual([after.semesters[0].courses[0].review_by, after.semesters[0].courses[0].letter, after.backlogs], [null, "P", []]);
  await saveResultEntry(me, { semester: "2", course_code: "ZZ104", credits: "4", internal_marks: "30", absent: "yes" });
  await assert.rejects(saveChangedMarks(me, { result: (await myResults(me))!.semesters[1].courses[0].try_id, external_marks: "30" }), /already gone/, "an absence has no answer script");
  const { rows } = await owner.query<{ action: string; row: string }>("SELECT action,to_jsonb(a)::text AS row FROM audit_event a WHERE institution_id=$1 AND actor_id=$2 AND action IN ('results.try_saved','results.review_date_saved','results.marks_changed')", [f.institution, me.account]);
  assert.equal(new Set(rows.map(r => r.action)).size, 3);
  assert.ok(rows.every(r => !r.row.includes("ZZ10")), "ids only");
});

test("the build before this one still saves and removes on the new tables", async () => {
  await clean();
  const me = as("student"), app = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const save = () => app.query<{ id: string }>(`INSERT INTO student_result_entry (institution_id,student_id,semester,course_code,course_name,credits,internal_marks,external_marks) VALUES ($1,$2,1,'ZZ105',NULL,4,30,10)
      ON CONFLICT (institution_id,student_id,semester,course_code) DO UPDATE SET course_name=EXCLUDED.course_name,credits=EXCLUDED.credits,internal_marks=EXCLUDED.internal_marks,external_marks=EXCLUDED.external_marks,updated_at=clock_timestamp() RETURNING id`, [me.institution, me.account]);
    const { rows: [{ id: entry }] } = await save();
    await saveResultTry(me, { entry, attempt: "2", internal_marks: "30", external_marks: "30" });
    assert.equal((await save()).rows[0].id, entry);
    assert.equal((await app.query("DELETE FROM student_result_entry WHERE institution_id=$1 AND student_id=$2 AND id=$3", [me.institution, me.account, entry])).rowCount, 1);
    assert.deepEqual((await myResults(me))!.semesters, []);
  } finally { await app.end(); }
});
