// The class roll sheet's rules that need no database: roll numbers, "4, 17, 23" entry, marks and their counts.
// Shared by the page in the teacher's browser and by the server, so both read an entry the same way.

export type Mark = "present" | "absent" | "late" | "late-manual";
export type Marks = Record<string, Mark>;
export type RollStudent = { student: string; name: string; usn?: string | null };

const digitsAtEnd = (usn: string) => /\d+$/.exec(usn)?.[0] ?? "";

/** The number a teacher calls: the last three digits of the USN without leading zeros (4XX24EE004 is 4). Null without a USN. */
export function rollNumber(usn: string | null | undefined): number | null {
  const digits = digitsAtEnd((usn ?? "").trim());
  return digits ? Number(digits.slice(-3)) : null;
}

export const studentLabel = (s: RollStudent) => s.name.trim() || s.usn || "Name not given";
/** "4 Asha Sen", or just the name without a USN. */
/** How much room a name needs on a phone's half-wide tile, so that no part of it is broken: one long word is set smaller, a very long one takes the whole row. */
export const nameRoom = (s: RollStudent) => { const longest = Math.max(...studentLabel(s).split(/\s+/).map(word => word.length)); return longest > 15 ? "row" as const : longest > 12 ? "small" as const : undefined; };
export const calledAs = (s: RollStudent) => { const n = rollNumber(s.usn); return n === null ? studentLabel(s) : `${n} ${studentLabel(s)}`; };

/** Register order: by roll number, then USN; students without a USN come last, by name. */
export function inRollOrder<T extends RollStudent>(students: readonly T[]): T[] {
  return [...students].sort((a, b) => (rollNumber(a.usn) ?? Infinity) - (rollNumber(b.usn) ?? Infinity)
    || (a.usn ?? "").localeCompare(b.usn ?? "", "en", { numeric: true }) || studentLabel(a).localeCompare(studentLabel(b), "en", { numeric: true }));
}

export type RollEntry = {
  /** Students named without doubt, each once, in the order typed. */
  matched: string[];
  /** One plain sentence for each part that was not marked. */
  problems: string[];
  /** The parts that were not marked, as typed, so they can stay in the box. */
  rest: string[];
};

/**
 * Reads roll numbers typed as "4, 17, 23", "4 17 23", "4.17.23", "004;017" or as the end of a USN ("EE004", "24EE004").
 * A number that fits no student or more than one is named and never guessed, and "4-7" is refused because it can mean
 * two students or four.
 */
export function parseRollEntry(text: string, students: readonly RollStudent[]): RollEntry {
  const entry: RollEntry = { matched: [], problems: [], rest: [] };
  const usn = (s: RollStudent) => (s.usn ?? "").trim().toUpperCase();
  const refuse = (part: string, why: string) => {
    if (entry.rest.includes(part)) return;
    entry.rest.push(part);
    entry.problems.push(why);
  };
  // Digits of any script a phone keyboard may type (Kannada, Devanagari) read as 0 to 9.
  const plain = text.normalize("NFKC").replace(/\p{Nd}/gu, d => {
    let zero = d.codePointAt(0)!;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1)) && d.codePointAt(0)! - zero < 9) zero -= 1;
    return /\d/.test(d) ? d : String(d.codePointAt(0)! - zero);
  }).toUpperCase().replace(/\s*[-\u2010-\u2015\u2212]\s*/g, "-").replace(/\bAND\b/g, " ")
    .replace(/(\d)\s*(?:TO|TILL|THROUGH)\s*(?=\d)/g, "$1-");  // "4 to 7" is the same doubt as "4-7"
  for (const raw of plain.split(/[^\p{L}\p{N}-]+/u)) {
    let part = raw.replace(/^-+|-+$/g, "");
    if (/[A-Z]/.test(part)) part = part.replaceAll("-", "");  // "EE-004" is one USN ending
    if (!part) continue;
    if (part.includes("-")) { refuse(part, `“${part}” can mean two numbers or all between them. Type each roll number.`); continue; }
    let found: RollStudent[];
    if (/^\d+$/.test(part)) {
      found = part.length <= 3 ? students.filter(s => rollNumber(s.usn) === Number(part))
        : students.filter(s => usn(s) === part || digitsAtEnd(usn(s)).endsWith(part));
    } else found = students.filter(s => usn(s) !== "" && usn(s).endsWith(part));
    if (found.length === 1) { if (!entry.matched.includes(found[0].student)) entry.matched.push(found[0].student); }
    else if (!found.length) refuse(part, `No student in this class has roll number ${part}. Correct it or remove it.`);
    else refuse(part, found.length <= 4 ? `${part} fits ${found.length} students: ${found.map(s => `${studentLabel(s)} (${s.usn})`).join(", ")}. Tap the right one in the list.`
      : `${part} fits ${found.length} students. Type more of the USN.`);
  }
  return entry;
}

export type Counts = { present: number; absent: number; late: number };
export function countMarks(marks: Marks): Counts {
  const all = Object.values(marks);
  const absent = all.filter(m => m === "absent").length, late = all.filter(m => m === "late" || m === "late-manual").length;
  return { present: all.length - absent - late, absent, late };
}
/** "57 present, 3 absent", with ", 1 late" only when someone arrived late. */
export const countWords = (c: Counts) => `${c.present} present, ${c.absent} absent${c.late ? `, ${c.late} late` : ""}`;
/** What the teacher confirmed, sent back with the save so the server can check it against the marks. */
export const confirmation = (c: Counts) => `${c.present}.${c.absent}.${c.late}`;

/** A full set of marks: everyone present except the marks given. Students no longer on the list are left out. */
export const fullMarks = (students: readonly { student: string }[], given: Partial<Marks>): Marks =>
  Object.fromEntries(students.map(s => [s.student, given[s.student] ?? "present"]));
/** Only the marks that are not present: what a phone keeps, and what a form has to send. */
export const exceptions = (marks: Marks): Marks => Object.fromEntries(Object.entries(marks).filter(([, m]) => m !== "present"));
export const sameMarks = (a: Marks, b: Marks) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);

/**
 * What to do with unsent marks a phone kept for this class. Same record as when they were made: put them back. A newer record
 * with the very same marks: the save went through and only its answer was lost, so forget them. Anything else: ask, never apply.
 */
export function settleKept(kept: { revision: number; marks: Partial<Marks>; reason?: string }, saved: { revision: number; marks: Marks }) {
  const marks = fullMarks(Object.keys(saved.marks).map(student => ({ student })), kept.marks);
  if (sameMarks(marks, saved.marks) && (!kept.reason || kept.revision !== saved.revision)) return { action: "forget" as const, marks };
  return { action: kept.revision === saved.revision ? "restore" as const : "ask" as const, marks };
}

const markValues = new Set<string>(["present", "absent", "late", "late-manual"]);
/**
 * Marks from the roll sheet's form, with or without JavaScript. `roll` lists every student the teacher saw; `mark:ID` is a
 * mark chosen on the check step (or a late mark carried along), `manual:ID` keeps a late mark late despite a bus delay, and a
 * ticked `absent` box wins. Everyone else is present.
 */
export function readMarks(form: FormData): Marks {
  const absent = new Set(form.getAll("absent").map(String));
  return Object.fromEntries(form.getAll("roll").map(String).filter(Boolean).slice(0, 500).map(id => {
    const chosen = String(form.get(`mark:${id}`) ?? "present");
    const mark = absent.has(id) ? "absent" : !markValues.has(chosen) ? "present"
      : chosen === "late" && form.get(`manual:${id}`) ? "late-manual" : chosen;
    return [id, mark as Mark];
  }));
}

type Waiting = { id: string; start: Date; finish: Date };
/** The class "Take attendance" opens by itself: the only one going on now, or the only one waiting. Otherwise the teacher chooses. */
export function pickClass<T extends Waiting>(waiting: readonly T[], now: Date): T | null {
  const live = waiting.filter(c => c.start <= now && now < c.finish);
  return live.length === 1 ? live[0] : !live.length && waiting.length === 1 ? waiting[0] : null;
}

/** The roll sheet's stable address. Without a class it opens the class going on now, or lists the classes that wait. */
export const rollSheetHref = (scope: { institution: string }, session?: string) =>
  `/attendance/take?${new URLSearchParams({ institution: scope.institution, role: "faculty", ...(session && { session }) })}`;
