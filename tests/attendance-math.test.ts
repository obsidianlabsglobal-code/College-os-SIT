// covers: SA-008
import assert from "node:assert/strict";
import { test } from "node:test";
import { attendanceStand, classesNeeded, classesSpare, meetsMinimum, termPlan } from "../lib/attendance-math";

test("classes needed matches the founder contract and exact boundaries", () => {
  assert.equal(classesNeeded(130, 150, 90), 50); // Design Bible: 130/150 needs 50 consecutive classes for 90%
  assert.equal(classesNeeded(135, 150, 90), 0);
  assert.equal(classesNeeded(134, 150, 90), 10);
  assert.equal(classesNeeded(0, 0, 75), 0);
  assert.equal(classesNeeded(2, 4, 75), 4);
  assert.equal(classesNeeded(9, 10, 100), null);
  assert.equal(classesNeeded(10, 10, 100), 0);
  for (let present = 0; present <= 40; present++) for (let recorded = present; recorded <= 40; recorded++) for (const target of [50, 75, 85, 90, 99]) {
    const n = classesNeeded(present, recorded, target)!;
    assert.ok(100 * (present + n) >= target * (recorded + n));
    if (n > 0) assert.ok(100 * (present + n - 1) < target * (recorded + n - 1));
  }
  assert.throws(() => classesNeeded(5, 4, 75), RangeError);
  assert.throws(() => classesNeeded(1, 4, 0), RangeError);
});

test("spare classes keep the target and one more would breach it", () => {
  assert.equal(classesSpare(135, 150, 90), 0);
  assert.equal(classesSpare(140, 150, 90), 5);
  assert.equal(classesSpare(130, 150, 90), 0);
  const m = classesSpare(140, 150, 90);
  assert.ok(100 * 140 >= 90 * (150 + m) && 100 * 140 < 90 * (150 + m + 1));
});

test("exhaustive: the term plan and consecutive classes match a brute-force search for every minimum from 1 to 100", () => {
  // Every count up to 24 classes, every remaining timetable up to 16 classes (none included), every whole-number minimum. The search
  // knows only the exam rule (meetsMinimum) and tries each number of classes in turn.
  let checked = 0;
  const wrong = (what: string, ...at: unknown[]) => assert.fail(`${what} at ${JSON.stringify(at)}`);
  for (let counted = 0; counted <= 24; counted++) for (let present = 0; present <= counted; present++) for (let min = 1; min <= 100; min++) {
    // Consecutive classes: with nothing recorded there is nothing to recover, so 0; otherwise the first number that meets the rule.
    let next: number | null = counted ? null : 0;
    if (counted && !(min === 100 && present < counted)) for (let n = 0; ; n++) if (meetsMinimum(present + n, counted + n, min)) { next = n; break; }
    if (classesNeeded(present, counted, min) !== next) wrong("classesNeeded", present, counted, min, next);
    let spare = 0;
    if (counted && next === 0) while (meetsMinimum(present, counted + spare + 1, min)) spare++;
    if (counted && classesSpare(present, counted, min) !== spare) wrong("classesSpare", present, counted, min, spare);
    for (let left = 0; left <= 16; left++) {
      const plan = termPlan(present, counted, left, min), total = counted + left;
      let attend: number | null = null;
      for (let n = 0; n <= left; n++) if (meetsMinimum(present + n, total, min)) { attend = n; break; }
      if (plan.attend !== attend || plan.miss !== (attend === null ? 0 : left - attend)) wrong("termPlan", present, counted, left, min, attend, plan);
      if (total ? Math.abs(plan.best! - 100 * (present + left) / total) > 0.1 : plan.best !== null) wrong("best", present, counted, left, min, plan);
      // Never show an unreachable minimum as reached.
      if (attend === null && total && plan.best! >= min) wrong("best reads as enough", present, counted, left, min, plan);
      // Excusing an absence (it is no longer counted) never asks for more classes, and never loses a reachable minimum.
      if (present < counted) {
        const excused = termPlan(present, counted - 1, left, min).attend;
        if (attend !== null && counted - 1 + left > 0 && (excused === null || excused > attend)) wrong("excused", present, counted, left, min, attend, excused);
      }
      const stand = attendanceStand(present, counted, left, min);
      const expected = !counted ? "none" : !meetsMinimum(present, counted, min) ? "below" : left && present < counted && !meetsMinimum(present, counted + 1, min) ? "edge" : "ok";
      if (stand !== expected) wrong("stand", present, counted, left, min, stand, expected);
      checked++;
    }
  }
  assert.equal(checked, 325 * 100 * 17);
});

test("a figure just under the minimum is not rounded up to it, and 100% is only possible without an absence", () => {
  assert.deepEqual(termPlan(160, 189, 4, 85), { attend: null, miss: 0, best: 84.9 }); // 164 of 193 is 84.97%
  assert.deepEqual(termPlan(5, 5, 3, 100), { attend: 3, miss: 0, best: 100 });
  assert.deepEqual(termPlan(4, 5, 3, 100), { attend: null, miss: 0, best: 87.5 });
  assert.equal(attendanceStand(0, 0, 5, 75), "none");
  assert.equal(attendanceStand(3, 4, 5, null), "no-rule");
  assert.equal(attendanceStand(3, 3, 5, 85), "ok"); // never absent: early in the term is not a warning
  assert.equal(attendanceStand(3, 4, 0, 75), "ok"); // no next class to miss
});
