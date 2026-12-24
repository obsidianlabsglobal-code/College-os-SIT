// Deterministic attendance arithmetic shared by every surface (no model, no floating rounding in decisions).

// Consecutive future classes a student must attend to reach `target` percent:
// smallest n >= 0 with 100*(present+n) >= target*(recorded+n). null when the target can never be met.
export function classesNeeded(present: number, recorded: number, target: number) {
  if (!Number.isInteger(present) || !Number.isInteger(recorded) || present < 0 || present > recorded) throw new RangeError("Invalid attendance counts.");
  if (!(target > 0 && target <= 100)) throw new RangeError("Target must be in (0, 100].");
  const deficit = target * recorded - 100 * present;
  if (deficit <= 0) return 0;
  if (target === 100) return null;
  return Math.ceil(deficit / (100 - target));
}

// Classes that can still be missed while staying at or above `target`: largest m with 100*present >= target*(recorded+m).
export function classesSpare(present: number, recorded: number, target: number) {
  if (classesNeeded(present, recorded, target) !== 0) return 0;
  return Math.floor((100 * present - target * recorded) / target);
}

// The exam attendance rule, shared by SEE eligibility (lib/see-eligibility.ts assess) and the student's term plan, so the two
// can never disagree: at least `minimum` percent of the counted classes (recorded minus excused absences), none counted means not met.
export function meetsMinimum(present: number, counted: number, minimum: number) {
  return counted > 0 && 100 * present >= minimum * counted;
}

/**
 * The rest of the term, when `remaining` more classes are scheduled and every one of them will be counted: the fewest of them
 * the student must attend to finish at or above `minimum` (null when even all of them are not enough), how many they can then
 * miss, and the percentage they finish on if they attend them all (null when nothing is recorded or scheduled).
 */
export function termPlan(present: number, counted: number, remaining: number, minimum: number) {
  if (![present, counted, remaining].every(Number.isInteger) || present < 0 || present > counted || remaining < 0) throw new RangeError("Invalid attendance counts.");
  if (!(minimum > 0 && minimum <= 100)) throw new RangeError("Minimum must be in (0, 100].");
  const total = counted + remaining;
  const tenths = total ? 1000 * (present + remaining) / total : null;
  const best = tenths === null ? null : Math.round(tenths) / 10;
  const deficit = minimum * total - 100 * present;
  const attend = deficit <= 0 ? 0 : Math.ceil(deficit / 100);
  // Out of reach: a figure that only rounding lifts to the minimum (84.97% to 85%) is rounded down, so it never reads as enough.
  if (!total || attend > remaining) return { attend: null, miss: 0, best: best !== null && best >= minimum ? Math.floor(tenths!) / 10 : best };
  return { attend, miss: remaining - attend, best };
}

/** Where a subject stands against the exam rule today, by the same exact counts: `edge` is at or above the minimum, but with at
 * least one absence counted and no room left, so missing the next class takes it below. `remaining` 0 means no next class. */
export type AttendanceStand = "no-rule" | "none" | "below" | "edge" | "ok";
export function attendanceStand(present: number, counted: number, remaining: number | null, minimum: number | null): AttendanceStand {
  if (minimum === null) return "no-rule";
  if (!counted) return "none";
  if (!meetsMinimum(present, counted, minimum)) return "below";
  return remaining !== 0 && present < counted && !meetsMinimum(present, counted + 1, minimum) ? "edge" : "ok";
}
