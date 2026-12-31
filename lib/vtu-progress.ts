import { CIE_MIN, examNeeded, grade, SEE_MAX, sgpa, cgpa, type Graded, type Letter } from "./vtu-grades";

// What a student's own typed results say about subjects to clear, moving to the next year, and marks that change after a revaluation.
// Pure functions: guidance for the student alone. Nothing here decides eligibility, attendance, results or exams anywhere in the app.
//
// Every number below is from VTU's own regulations for the 2022 scheme, "22OB" ("Award of Bachelor of Engineering / Technology degree, 2022"):
//   https://vtu.ac.in/wp-content/uploads/2023/05/Regulations-Clr-BE-BTECH-2022-611-02052023.pdf   (read 31 Dec 2026)
// The 2025 regulations, "25OB", for students admitted from 2025-26, have the same first-year limit (25OB24.2):
//   https://vtu.ac.in/wp-content/uploads/2026/05/B.E.B.Tech2025.pdf   (read 31 Dec 2026)
export const REGULATION_2022 = "https://vtu.ac.in/wp-content/uploads/2023/05/Regulations-Clr-BE-BTECH-2022-611-02052023.pdf";
export const REGULATION_2025 = "https://vtu.ac.in/wp-content/uploads/2026/05/B.E.B.Tech2025.pdf";

/** 22OB 6.4(1)(a), REGULATION_2022: "Students having "F" grades for the courses totaling to more than 16 credits in the 1st and 2nd semesters of the
 * first year of the programme shall not be permitted to move to the 3rd semester (2nd year) of the programme. These courses include courses marked as DX." */
export const FIRST_YEAR_CREDIT_LIMIT = 16;
/** 22OB 6.4(4), REGULATION_2022: "A student shall be given admission to the 7th semester (IV year) provided he/she passes all courses of 1st and 2nd semesters." */
export const FIRST_YEAR_SEMESTERS = 2;
/** 22OB 5.2, REGULATION_2022: eight academic years from the first admission, six for students admitted to the third semester (lateral entry). */
export const YEARS_ALLOWED = { regular: 8, lateral: 6 } as const;
// Subjects with 0 credits. 22OB 2.23 and 3.3, REGULATION_2022: non-credit mandatory courses "shall not be considered for CGPA calculation and vertical progression,
// but completion of the courses shall be mandatory for the award of a degree." So they are listed as still to clear and never counted in a year's credits.

/** VTU's own latest notice found for the 2022 scheme, posted 5 November 2026 (3rd to 8th semester, summer and makeup exam). It names two things to apply for,
 * revaluation and photocopy, and says "Revaluation facility is not available for the subjects with MCQ's and OMR answer". It names no other way,
 * and does not say how the marks after a revaluation are decided, so neither is stated anywhere in the app. Fees change by notice and are not copied. */
export const REVALUATION_NOTICE = { href: "https://vtu.ac.in/en/2026/11/41963/", posted: "5 November 2026" } as const;

export type Attempt = { id: string; attempt: number; internal_marks: number; external_marks: number | null; review_by: string | null };
/** One subject as the student typed it: a code in a semester, with every try, the first one first. */
export type Subject = { id: string; semester: number; course_code: string; course_name: string | null; credits: number; tries: Attempt[] };
export type Failed = "internal" | "exam" | "total" | "absent";

/** Which part stopped the subject; null when it is passed. */
export function failedPart(internal: number, external: number | null): Failed | null {
  const g = grade(internal, external);
  return g.passed ? null : internal < CIE_MIN ? "internal" : external === null ? "absent" : g.reason.startsWith("Total") ? "total" : "exam";
}

/** The try that gives the subject its grade: the one that passed, else the newest. 22OB 6.5(2): a failed course gets its grade "based on the marks he scores while passing". */
export function countingTry(tries: Attempt[]): Attempt & Graded {
  const inOrder = [...tries].sort((a, b) => a.attempt - b.attempt).map(t => ({ ...t, ...grade(t.internal_marks, t.external_marks) }));
  return inOrder.find(t => t.passed) ?? inOrder.at(-1)!;
}

export type Backlog = { id: string; semester: number; course_code: string; course_name: string | null; credits: number; failed: Failed; letter: Letter; reason: string;
  internal_marks: number; external_marks: number | null;
  /** Every try typed for this code, and how many of them VTU counts: 22OB 6.3(9), an appearance or an absence after enough internal marks. */
  tries: number; examTries: number; lastAttempt: number; next: string };

/** 22OB 4.3(7): after an F the subject is written again and "the CIE marks awarded to the student at the first attempt [...] shall be carried forward"; 4.2(10): below 40% the student
 * registers for the course again. The marks needed are those of lib/vtu-grades.ts (6.3(2) and 6.3(3)). */
const needed = (failed: Failed, internal: number) => failed === "internal"
  ? `Take the subject again and get at least ${CIE_MIN} of 50 in internal marks. Then you can write the exam.`
  : `Your internal marks of ${internal} stay. You need at least ${examNeeded(internal).pass} of ${SEE_MAX} in the exam.`;

/** Subjects still to clear, one line for each subject code. A pass in any try, also one typed under a later semester, clears the code. */
export function openBacklogs(subjects: Subject[]): Backlog[] {
  const codes = [...new Set(subjects.map(s => s.course_code))];
  return codes.flatMap(code => {
    const same = subjects.filter(s => s.course_code === code).sort((a, b) => a.semester - b.semester);
    const tries = same.flatMap(s => s.tries.map(t => ({ t, s })));
    if (tries.some(({ t }) => grade(t.internal_marks, t.external_marks).passed)) return [];
    const first = same[0], last = same.at(-1)!, now = countingTry(last.tries), failed = failedPart(now.internal_marks, now.external_marks)!;
    return [{ id: last.id, semester: first.semester, course_code: code, course_name: last.course_name ?? first.course_name, credits: last.credits, failed, letter: now.letter, reason: now.reason,
      internal_marks: now.internal_marks, external_marks: now.external_marks, tries: tries.length, examTries: tries.filter(({ t }) => t.internal_marks >= CIE_MIN).length,
      lastAttempt: Math.max(...last.tries.map(t => t.attempt)), next: needed(failed, now.internal_marks) }];
  }).sort((a, b) => a.semester - b.semester || a.course_code.localeCompare(b.course_code));
}

const sum = (list: { credits: number }[]) => list.reduce((n, x) => n + x.credits, 0);

export type YearStep = { year: 2 | 3 | 4;
  /** yes and no: what the regulation's words give for the typed entries. more: entries are missing. ask: the regulation's words do not settle it. */
  answer: "yes" | "no" | "more" | "ask"; why: string; clause: string; credits: number };

/** Whether the regulation lets the student move on, for the year after the newest semester typed and every later one. Empty before any entry and from semester 7 on. */
export function yearSteps(subjects: Subject[]): YearStep[] {
  if (!subjects.length) return [];
  const newest = Math.max(...subjects.map(s => s.semester)), open = openBacklogs(subjects).filter(b => b.credits > 0);
  const first = open.filter(b => b.semester <= FIRST_YEAR_SEMESTERS), has = (n: number) => subjects.some(s => s.semester === n);
  // Lateral entry joins in semester 3: nothing of semester 1 or 2 is typed. The same is true of somebody who has not typed them yet, so both are said.
  const noFirstYear = !has(1) && !has(2), missing = [1, 2].filter(n => !has(n));
  const add = `Add your semester ${missing.join(" and ")} subjects to see this.`;
  const steps: YearStep[] = [];
  if (newest <= 2) {
    const short = first.filter(b => b.failed === "internal"), absent = first.filter(b => b.failed === "absent"), counted = sum(first) - sum(absent), all = sum(first);
    const step = (answer: YearStep["answer"], why: string, clause = "22OB 6.4(1)(a)") => steps.push({ year: 2, answer, why, clause, credits: all });
    if (counted > FIRST_YEAR_CREDIT_LIMIT) step("no", `You have ${counted} credits to clear in semesters 1 and 2. The limit is ${FIRST_YEAR_CREDIT_LIMIT}.${absent.length ? ` ${sum(absent)} more, where you were absent, are not in this count.` : ""}`);
    // The clause counts F and DX. It does not name AB, the grade for an absence.
    else if (all > FIRST_YEAR_CREDIT_LIMIT) step("ask", `You have ${all} credits to clear, ${sum(absent)} of them because you were absent. The limit is ${FIRST_YEAR_CREDIT_LIMIT}, and the rule does not say if an absence counts.`);
    // 22OB 6.4(1)(b): "The students who fail to satisfy CIE and attendance requirement shall repeat the courses whenever offered next and become eligible for the 2nd year."
    else if (short.length) step("ask", `Your ${all} credits to clear are within the limit of ${FIRST_YEAR_CREDIT_LIMIT}. But ${short.map(b => b.course_code).join(", ")} has too few internal marks, and the rule asks you to repeat such a subject.`, "22OB 6.4(1)(a) and (b)");
    else if (missing.length) step("more", `So far ${all} credits to clear. The limit is ${FIRST_YEAR_CREDIT_LIMIT} for semesters 1 and 2 together. ${add}`);
    else step("yes", all ? `You have ${all} credits to clear in semesters 1 and 2. The limit is ${FIRST_YEAR_CREDIT_LIMIT}.` : "You have no credits to clear in semesters 1 and 2.");
  }
  // The step to year 3 is asked once the 2nd year has begun. Before that the 2nd year's own answer stands, and a "yes" further on would contradict a "no" there.
  if (newest > 2 && newest <= 4) {
    const later = open.filter(b => b.semester > 2), absent = later.filter(b => b.failed === "absent"), short = later.filter(b => b.failed === "internal");
    // 22OB 6.4(3)(a), from the 3rd semester: a student with an F "shall be allowed to move forward to the next semester (odd /even) irrespective of several "F" grades".
    // 22OB 6.4(2): with too few internal marks the student moves forward too, and "shall mandatorily obtain the required CIE in the subsequent semester".
    steps.push({ year: 3, credits: sum(open), ...absent.length
      ? { answer: "ask", clause: "22OB 6.4(3)(a)", why: `Failed exams do not stop you here. But the rule speaks of students who wrote the exam, and you were absent in ${absent.map(b => b.course_code).join(", ")}.` }
      : { answer: "yes", clause: short.length ? "22OB 6.4(2) and (3)(a)" : "22OB 6.4(3)(a)", why: short.length
        ? `Subjects to clear do not stop you here. Get the missing internal marks in ${short.map(b => b.course_code).join(", ")} in the next semester.`
        : "From semester 3 on, subjects to clear do not stop you from moving to the next semester." } });
  }
  if (newest <= 6) steps.push({ year: 4, clause: "22OB 6.4(4)", credits: sum(first), ...first.length
    ? { answer: "no", why: `First clear every subject of semesters 1 and 2: ${first.map(b => b.course_code).join(", ")}.` }
    : noFirstYear ? { answer: "ask", why: "The rule asks for every subject of semesters 1 and 2. Add yours. If you joined in semester 3 (lateral entry), the rule has no line of its own for you." }
    : missing.length ? { answer: "more", why: `You need every subject of semesters 1 and 2. ${add}` }
    : { answer: "yes", why: "You passed every subject you typed for semesters 1 and 2." } });
  return steps;
}

export type Gain = { more: number; exam: number; total: number; letter: Letter; passed: boolean; sgpa: number | null; cgpa: number | null };
type Counted = { id: string; semester: number; course_code: string; passed: boolean; credits: number; internal_marks: number; points: number };

/** The rows a CGPA counts: a subject typed under two semesters counts once, with the row that passed, else the newest. Each semester's own SGPA keeps the rows typed there. */
export const countedOnce = <T extends { semester: number; course_code: string; passed: boolean }>(rows: T[]): T[] =>
  rows.filter(r => !rows.some(o => o !== r && o.course_code === r.course_code && (o.passed === r.passed ? o.semester > r.semester : o.passed)));

/** What more exam marks would change: one line for each number of marks that brings a new grade, the smallest first. Empty when no more marks can change the grade:
 * an absence has no answer script, and too few internal marks stay too few. */
export function gains(courses: Counted[], id: string, external: number | null): Gain[] {
  const course = courses.find(c => c.id === id);
  if (!course || external === null || course.internal_marks < CIE_MIN) return [];
  const out: Gain[] = [];
  let letter = grade(course.internal_marks, external).letter;
  for (let exam = external + 1; exam <= SEE_MAX; exam++) {
    const g = grade(course.internal_marks, exam);
    if (g.letter === letter) continue;
    letter = g.letter;
    const next = courses.map(c => c.id === id ? { ...c, points: g.points, passed: g.passed } : c), once = countedOnce(next);
    const each = [...new Set(next.map(c => c.semester))].map(s => ({ semester: s, of: sgpa(next.filter(c => c.semester === s)) }));
    out.push({ more: exam - external, exam, total: g.total!, letter, passed: g.passed, sgpa: each.find(e => e.semester === course.semester)!.of?.sgpa ?? null,
      cgpa: cgpa(each.flatMap(e => sgpa(once.filter(c => c.semester === e.semester)) ?? []))?.cgpa ?? null });
  }
  return out;
}
