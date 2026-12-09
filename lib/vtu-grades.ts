// VTU B.E./B.Tech. 2022 scheme (22OB) grading, as pure functions. Marks are as printed on the VTU result sheet: internal (CIE)
// out of 50 and semester-end exam (SEE) out of 50 after scaling (the SEE is set for 100 and halved, 22OB 4.3(3)).
//   - 22OB 4.2(5) / 6.3(1): at least 40% of CIE (20 of 50) to sit the SEE.
//   - 22OB 6.3(2): at least 35% of the SEE maximum (17.5 of 50, so 18 in whole marks).
//   - 22OB 6.3(3): at least 40% of CIE + SEE together (40 of 100).
//   - 22OB 6.1-6.2: letter grades and grade points by the total out of 100.
//   - 22OB 6.6(2): SGPA = Σ(credits × grade point) / Σ credits; CGPA = Σ(semester credits × SGPA) / Σ semester credits; 2 decimals.
//   - 22OB 6.7-6.8: percentage = CGPA × 10; class by percentage.
// A failed course counts with grade point 0 in that semester's SGPA. Courses with 0 credits (non-credit mandatory) are graded
// but left out of SGPA and CGPA (22OB 2.23).

export const CIE_MAX = 50;
export const SEE_MAX = 50;
export const CIE_MIN = 20;
export const SEE_MIN = 18;
export const TOTAL_MIN = 40;

export type Letter = "O" | "A+" | "A" | "B+" | "B" | "C" | "P" | "F" | "AB";
export const GRADE_BANDS: { letter: Exclude<Letter, "F" | "AB">; from: number; points: number }[] = [
  { letter: "O", from: 90, points: 10 }, { letter: "A+", from: 80, points: 9 }, { letter: "A", from: 70, points: 8 }, { letter: "B+", from: 60, points: 7 },
  { letter: "B", from: 55, points: 6 }, { letter: "C", from: 50, points: 5 }, { letter: "P", from: 40, points: 4 },
];

export type Graded = { total: number | null; letter: Letter; points: number; passed: boolean; reason: string };

/** The grade for one course from its internal and exam marks. `external` null means absent from the exam. */
export function grade(internal: number, external: number | null): Graded {
  if (internal < CIE_MIN) return { total: external === null ? null : internal + external, letter: "F", points: 0, passed: false,
    reason: `Internal marks ${internal} of ${CIE_MAX} are below the ${CIE_MIN} needed to sit the exam` };
  if (external === null) return { total: null, letter: "AB", points: 0, passed: false, reason: "Absent from the semester-end exam" };
  const total = internal + external;
  if (external < SEE_MIN) return { total, letter: "F", points: 0, passed: false, reason: `Exam marks ${external} of ${SEE_MAX} are below the ${SEE_MIN} (35%) needed` };
  if (total < TOTAL_MIN) return { total, letter: "F", points: 0, passed: false, reason: `Total ${total} of 100 is below the ${TOTAL_MIN} needed` };
  const band = GRADE_BANDS.find(b => total >= b.from)!;
  return { total, letter: band.letter, points: band.points, passed: true, reason: "Passed" };
}

const two = (value: number) => Math.round(value * 100) / 100;

/** SGPA of one semester's courses. Null when no course carries credits. */
export function sgpa(courses: { credits: number; points: number }[]) {
  const counted = courses.filter(c => c.credits > 0);
  const credits = counted.reduce((sum, c) => sum + c.credits, 0);
  return credits ? { sgpa: two(counted.reduce((sum, c) => sum + c.credits * c.points, 0) / credits), credits } : null;
}

/** CGPA from each semester's SGPA and total credits. Null when no semester has an SGPA. */
export function cgpa(semesters: { sgpa: number; credits: number }[]) {
  const credits = semesters.reduce((sum, s) => sum + s.credits, 0);
  if (!credits) return null;
  const value = two(semesters.reduce((sum, s) => sum + s.credits * s.sgpa, 0) / credits);
  return { cgpa: value, credits, percent: two(value * 10), standing: classFor(value * 10) };
}

/** 22OB 6.8, by percentage (CGPA × 10). */
export function classFor(percent: number) {
  return percent >= 70 ? "First class with distinction" : percent >= 60 ? "First class" : percent >= 50 ? "Second class" : percent >= 40 ? "Pass class" : "Below pass";
}

export type Target = { letter: Exclude<Letter, "F" | "AB">; needed: number | null };

/**
 * The exam marks (out of 50) needed for a pass and for each grade, given internal marks out of 50 (may be fractional while
 * the internal marks are still a running share). `eligible` false means the internal marks are below the minimum to sit the exam.
 * A null `needed` means the grade can no longer be reached.
 */
export function examNeeded(internal: number) {
  const eligible = internal >= CIE_MIN;
  const need = (total: number) => { const n = Math.max(SEE_MIN, Math.ceil(total - internal)); return n <= SEE_MAX ? n : null; };
  return { eligible, pass: eligible ? need(TOTAL_MIN) : null,
    targets: GRADE_BANDS.map(b => ({ letter: b.letter, needed: eligible ? need(b.from) : null })) as Target[] };
}
