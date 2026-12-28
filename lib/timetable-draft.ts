import type { Table, TableCell } from "./office-files";
import type { Period } from "./timetable-periods";

// Turns a table read from a timetable file into a draft week for one class: which subject, teacher and lab batch sit in
// which day and period. Matching is deliberately strict. A cell is matched to a class subject only by an exact code, name
// or short name (or through the file's own course list); a teacher only by a full name or initials that point to exactly
// one teacher. Anything else stays in the draft marked "needs a choice", for the person to pick. Nothing is guessed.
// Pure: used by the server action that reads a file and by the page that shows the draft.

export type Teacher = { id: string; name: string };
export type ClassSubject = { id: string; name: string; code: string | null; teachers: Teacher[] };
export type ClassContext = { sectionName: string; periods: Period[]; subjects: ClassSubject[]; staff: Teacher[]; batches: { id: string; name: string }[] };

export type FileSubject = { key: string; code: string | null; name: string; teachers: string[]; add: boolean };
export type FileBatch = { key: string; name: string; add: boolean };
export type DraftEntry = {
  text: string;
  /** A subject of the class (offering id), or "new:<key>" for a subject from the file's course list, or "" when not chosen. */
  subject: string;
  teacher: string;
  /** A lab batch id, "new:<key>" for a batch named in the file, or "" for the whole class. */
  batch: string;
  room: string;
  skip: boolean;
  /** Names from the file for the teacher, shown when no College OS teacher matched. */
  teacherHint: string;
};
export type DraftCell = { day: number; slot: number; span: number; entries: DraftEntry[] };
export type Draft = {
  version: 1;
  fileName: string;
  tables: string[];
  table: number;
  /** The college's period plan when the draft was made, and the file's own periods if it gave times that differ. */
  periods: Period[];
  filePeriods: Period[] | null;
  useFilePeriods: boolean;
  /** Cells by day (1 Monday) and class period number (0 = the first class period, breaks not counted). */
  cells: DraftCell[];
  subjects: FileSubject[];
  batches: FileBatch[];
  room: string;
  notes: string[];
};

/** An entry's teacher who hasn't joined College OS yet: "pending:" and the name the file gives. */
export const PENDING = "pending:";
export const pendingName = (teacher: string) => teacher.startsWith(PENDING) ? teacher.slice(PENDING.length).trim() : null;

const dayNames: [RegExp, number][] = [[/^mon/i, 1], [/^tue/i, 2], [/^wed/i, 3], [/^thu/i, 4], [/^fri/i, 5], [/^sat/i, 6]];
export const dayOf = (text: string) => {
  const word = text.trim().split(/[\s.,:/-]+/)[0] ?? "";
  if (!/^(mon|tue|tues|wed|thu|thur|thurs|fri|sat)(day|nesday|rsday|urday|sday)?$/i.test(word)) return 0;
  return dayNames.find(([r]) => r.test(word))?.[1] ?? 0;
};
export const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
const breakWord = /\b(break|lunch|recess|tea|interval)\b/i;
const titleWords = /^(prof|professor|dr|mr|mrs|ms|miss|smt|sri|shri)\.?$/i;

/** "Prof. Swaroop N S" → "swaroop n s" words without titles; and its initials "SNS". */
export function personKeys(name: string) {
  const words = name.replace(/[.,]/g, " ").split(/\s+/).filter(w => w && !titleWords.test(w));
  return { full: words.join(" ").toLowerCase(), initials: words.map(w => w[0]).join("").toUpperCase() };
}

/** Times in a header cell: "9:00am - 09:55am", "1.45 pm to 2.40 pm", "10:50-11:10". Hours before 8 without am/pm are afternoon. */
export function headerTimes(text: string): [string, string] | null {
  const found = [...text.matchAll(/(\d{1,2})\s*[:.]\s*(\d{2})\s*(a\.?\s?m\.?|p\.?\s?m\.?)?/gi)].slice(0, 2).map(m => {
    let h = Number(m[1]); const min = Number(m[2]), half = m[3]?.toLowerCase().replace(/[^ap]/g, "");
    if (half === "p" && h < 12) h += 12; else if (half === "a" && h === 12) h = 0; else if (!half && h < 8) h += 12;
    return h < 24 && min < 60 ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : null;
  });
  return found.length === 2 && found[0] && found[1] && found[0] < found[1] ? [found[0], found[1]] : null;
}

type Column = { index: number; kind: "class" | "break" | "empty"; label: string; times: [string, string] | null };
type LegendItem = { code: string | null; acronym: string | null; title: string; faculty: string[]; initials: string[] };

const codePattern = /^[A-Z]{1,6}\s?-?\d{2,4}[A-Z]{0,2}$/i;

function legendFrom(rows: TableCell[][]): LegendItem[] {
  const items: LegendItem[] = [];
  let columns: { code?: number; acronym?: number; title?: number; faculty?: number; initials?: number } | null = null;
  for (const row of rows) {
    const texts = row.map(c => c.text.replace(/\n/g, " ").trim());
    const lower = texts.map(t => t.toLowerCase());
    if (lower.filter(t => /code|title|subject|course|faculty|teacher|initial|acronym|short/.test(t)).length >= 2) {
      const find = (r: RegExp) => { const i = lower.findIndex(t => r.test(t)); return i >= 0 ? i : undefined; };
      columns = { code: find(/code/), acronym: find(/acronym|short|abbr/), title: find(/title|subject name|course name|^subject$|^course$/),
        faculty: find(/faculty name|teacher|faculty$|staff|name of/), initials: find(/initial/) };
      continue;
    }
    if (!columns || texts.filter(Boolean).length < 2) continue;
    const at = (i?: number) => i === undefined ? "" : texts[i] ?? "";
    const title = at(columns.title) || at(columns.acronym);
    if (!title || title.length > 120) continue;
    const code = at(columns.code);
    const split = (s: string) => s.split(/\s*[/,]\s*|\s+and\s+/i).map(x => x.trim()).filter(Boolean);
    items.push({ code: codePattern.test(code) ? code.replace(/\s+/g, "").toUpperCase() : null, acronym: at(columns.acronym) || null, title,
      faculty: split(at(columns.faculty)), initials: split(at(columns.initials)).map(x => x.toUpperCase()) });
  }
  return items;
}

/** Splits a cell into what runs in it: "PE Lab (B1)/ SS & DSP Lab (B2) (HKS,SNS/GKM,SK)" is two batch entries. */
export function cellEntries(text: string): { text: string; batch: string | null; hints: string[] }[] {
  let body = text.replace(/\s+/g, " ").trim();
  // A trailing group of initials, "(HKS,SNS/GKM,SK)", split per entry by "/".
  let groups: string[][] = [];
  const tail = body.match(/\(([A-Z]{1,5}(?:\s*[,/&]\s*[A-Z]{1,5})+|[A-Z]{2,5})\)\s*$/);
  if (tail && !/^B\s*-?\d$/i.test(tail[1])) {
    groups = tail[1].split("/").map(g => g.split(/[,&]/).map(x => x.trim()).filter(Boolean));
    body = body.slice(0, tail.index).trim();
  }
  const batchToken = /\((?:batch|b)\s*-?\s*(\d)\)|\bbatch\s*-?\s*(\d)\b|\bB(\d)\b/i;
  const parts = batchToken.test(body) ? body.split(/\s*\/\s*|\s*;\s*|\n/).filter(Boolean) : [body];
  return parts.map((part, i) => {
    const m = part.match(batchToken);
    const batch = m ? `B${m[1] ?? m[2] ?? m[3]}` : null;
    return { text: (m ? part.replace(m[0], "") : part).replace(/\s+/g, " ").replace(/^[\s:;,-]+|[\s:;,-]+$/g, ""), batch,
      hints: groups.length === parts.length ? groups[i] : groups.length === 1 ? groups[0] : [] };
  });
}

function chooseTable(tables: Table[], sectionName: string) {
  const score = (t: Table) => t.rows.filter(r => r.slice(0, 2).some(c => dayOf(c.text))).length * 10
    + (norm(t.title + t.rows.slice(0, 3).flat().map(c => c.text).join(" ")).includes(norm(sectionName)) ? 5 : 0);
  return tables.reduce((best, t, i) => score(t) > score(tables[best]) ? i : best, 0);
}

/** Days written across the top (a column per day) are turned so each day is a row. */
function rowsByDay(table: Table): TableCell[][] {
  const flat = table.rows.map(row => { const out: TableCell[] = []; row.forEach(c => out.push({ text: c.span === 0 ? out.at(-1)?.text ?? "" : c.text, span: 1 })); return out; });
  const dayRows = table.rows.filter(r => r.slice(0, 2).some(c => dayOf(c.text))).length;
  const across = flat.findIndex(r => r.filter(c => dayOf(c.text)).length >= 3);
  if (dayRows >= 2 || across < 0) return table.rows;
  const width = Math.max(...flat.map(r => r.length));
  return Array.from({ length: width }, (_, c) => flat.map(r => ({ text: r[c]?.text ?? "", span: 1 })));
}

export function readDraft(tables: Table[], ctx: ClassContext, fileName: string, chosen?: number): Draft | { error: string } {
  const table = chosen !== undefined && tables[chosen] ? chosen : chooseTable(tables, ctx.sectionName);
  const rows = rowsByDay(tables[table]);
  const dayRowIndexes = rows.map((r, i) => ({ i, day: dayOf(r[0]?.text ?? "") || dayOf(r[1]?.text ?? ""), col: dayOf(r[0]?.text ?? "") ? 0 : 1 }))
    .filter(x => x.day > 0);
  if (dayRowIndexes.length < 2) return { error: "No days were found in this file. Each row of the timetable should start with the day (Mon, Tuesday...). The sample sheet shows the layout." };
  const dayCol = dayRowIndexes[0].col, first = dayRowIndexes[0].i;
  const headerRows = rows.slice(Math.max(0, first - 4), first).filter(r => r.some(c => c.text));
  const width = Math.max(...rows.slice(Math.max(0, first - 4), dayRowIndexes.at(-1)!.i + 1).map(r => r.length));
  const columns: Column[] = [];
  for (let c = dayCol + 1; c < width; c++) {
    const head = headerRows.map(r => r[c]?.span === 1 ? r[c].text : "").filter(Boolean).join(" ");
    const body = dayRowIndexes.map(d => rows[d.i][c]?.text ?? "").filter(Boolean);
    const times = headerTimes(head);
    // A break column: its header says so, or everything written in it is break words ("SHORT" / "BREAK" on two rows).
    const isBreak = breakWord.test(head) || (body.length > 0 && breakWord.test(body.join(" "))
      && body.every(t => /^(short|long|lunch|tea|break|recess|interval|[\s/&-])+$/i.test(t)));
    const label = head.replace(/(\d{1,2})\s*[:.]\s*(\d{2})\s*(a\.?\s?m\.?|p\.?\s?m\.?)?/gi, "").replace(/[-–—to]+\s*$/i, "").replace(/\s+/g, " ").trim();
    columns.push({ index: c, kind: isBreak ? "break" : !head && !body.length && !dayRowIndexes.some(d => rows[d.i][c]?.span === 0) ? "empty" : "class", label, times });
  }
  while (columns.at(-1)?.kind === "empty") columns.pop();
  const classColumns = columns.filter(c => c.kind !== "break" && c.kind !== "empty");
  if (!classColumns.length) return { error: "No periods were found in this file." };
  const notes: string[] = [];

  // Periods: the file's own times, when every class column has them.
  let filePeriods: Period[] | null = null;
  if (classColumns.every(c => c.times)) {
    const built: Period[] = [];
    let n = 0;
    for (const c of columns) {
      if (c.kind === "empty") continue;
      if (c.kind === "break") {
        const prev = built.at(-1), next = columns.slice(columns.indexOf(c) + 1).find(x => x.kind === "class")?.times;
        const times = c.times ?? (prev && next ? [prev.end, next[0]] as [string, string] : null);
        if (times && times[0] < times[1]) built.push({ label: /lunch/i.test(c.label + " " + rows.map(r => r[c.index]?.text ?? "").join(" ")) ? "Lunch" : "Break", start: times[0], end: times[1], kind: "break" });
        continue;
      }
      n++;
      built.push({ label: /^\d+$/.test(c.label) ? `P${c.label}` : c.label && c.label.length <= 12 && !/^(time|day|period)/i.test(c.label) ? c.label : `P${n}`, start: c.times![0], end: c.times![1], kind: "class" });
    }
    const ordered = built.every((p, i) => p.start < p.end && (i === 0 || built[i - 1].end <= p.start));
    const unique = new Set(built.map(p => p.label.toLowerCase())).size === built.length;
    if (ordered && unique && built.length <= 16) filePeriods = built;
  }
  const collegeClass = ctx.periods.filter(p => p.kind === "class");
  // Every period of the file is one of the college's periods (same start and end): its classes go on those periods.
  const onCollege = filePeriods?.filter(p => p.kind === "class").map(p => collegeClass.findIndex(c => c.start === p.start && c.end === p.end)) ?? null;
  const slotOf = (ordinal: number) => onCollege && onCollege.every(i => i >= 0) ? onCollege[ordinal] : ordinal;
  if (filePeriods && onCollege?.every(i => i >= 0)) { filePeriods = null; notes.push("The period times in the file match the college's period times."); }
  else if (filePeriods) notes.push("The period times in the file are different from the college's. Saving can switch the college to the file's times.");
  else notes.push(`The file has no full period times, so its ${classColumns.length} periods are placed on the college's periods in order.`);

  // The file's course list, if it has one.
  const gridEnd = dayRowIndexes.at(-1)!.i;
  // The course list may sit under the grid or in a table of its own (a Word file often has two tables).
  const legend = legendFrom([...rows.slice(0, Math.max(0, first - 4)), ...rows.slice(gridEnd + 1)]);
  for (const other of tables.filter((_, i) => i !== table)) legend.push(...legendFrom(other.rows));
  const titleText = [tables[table].title, ...rows.slice(0, first).flat().map(c => c.text)].join(" ");
  const room = titleText.match(/\broom\s*(?:no\.?|number|#)?\s*[:\-]?\s*([A-Za-z]{0,4}[-\s]?\d{1,4}[A-Za-z]?)\b/i)?.[1]?.replace(/\s+/g, "") ?? "";

  const fileSubjects: FileSubject[] = [];
  const fileBatches: FileBatch[] = [];
  const subjectKey = (code: string | null, name: string) => code ? `code:${norm(code)}` : `name:${norm(name)}`;

  // Subject matching, strict and unique.
  const byNorm = (list: ClassSubject[], pick: (s: ClassSubject) => string | null, key: string) => {
    const hits = list.filter(s => { const v = pick(s); return v && norm(v) === key; });
    return hits.length === 1 ? hits[0] : null;
  };
  const acronym = (name: string) => name.split(/[\s&-]+/).filter(w => w && !/^(and|of|the|for|in)$/i.test(w)).map(w => w[0]).join("").toLowerCase();
  // The file's own course list entry for a cell; "ambiguous" when the list gives the text to more than one course (two "PE"s).
  const legendFor = (text: string): LegendItem | "ambiguous" | null => {
    const key = norm(text);
    if (!key) return null;
    for (const field of ["code", "acronym", "title"] as const) {
      const hits = legend.filter(l => l[field] && norm(l[field]!) === key);
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) return "ambiguous";
    }
    return null;
  };
  const subjectFor = (text: string, item: LegendItem | null) => {
    const key = norm(text);
    if (item) {
      const hit = (item.code && byNorm(ctx.subjects, s => s.code, norm(item.code))) || byNorm(ctx.subjects, s => s.name, norm(item.title));
      if (hit) return hit;
    }
    return byNorm(ctx.subjects, s => s.code, key) || byNorm(ctx.subjects, s => s.name, key)
      || (key.length >= 2 ? (ctx.subjects.filter(s => acronym(s.name) === key).length === 1 ? ctx.subjects.find(s => acronym(s.name) === key)! : null) : null);
  };
  const staffBy = (hint: string) => {
    const k = personKeys(hint);
    const full = ctx.staff.filter(t => k.full && personKeys(t.name).full === k.full);
    if (full.length === 1) return full[0];
    if (/^[A-Z]{2,5}$/.test(hint.trim())) {
      const initials = ctx.staff.filter(t => personKeys(t.name).initials === hint.trim());
      if (initials.length === 1) return initials[0];
    }
    return null;
  };

  const known = (text: string) => { const item = legendFor(text); return item !== null || subjectFor(text, null) !== null; };
  // A cell that also names its teacher: "Subject (Teacher)", "Subject - Teacher" or "Subject Teacher". Read only when what is
  // left is a subject by itself, and the name is one teacher's; a full name in brackets that fits nobody is kept to ask about.
  const withTeacher = (text: string): { subject: string; names: string[] } | null => {
    if (known(text)) return null;
    const bracket = text.match(/^(.+?)\s*[([]([^()[\]]+)[)\]]$/), words = text.split(" ");
    const ways = bracket ? [[bracket[1], bracket[2]]] : words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" ").replace(/[\s:;,/–—-]+$/, ""), words.slice(i + 1).join(" ").replace(/^[\s:;,/–—-]+/, "")]);
    for (const [subject, name] of ways) {
      if (!known(subject)) continue;
      const names = name.split(/\s*[,/&]\s*|\s+and\s+/i).filter(Boolean), found = names.filter(n => staffBy(n));
      if (found.length) return { subject, names: found };
      if (bracket && /^\p{L}[\p{L}.]*( \p{L}[\p{L}.]*)+$/u.test(name.trim())) return { subject, names: [name.trim()] };
    }
    return null;
  };

  const cells: DraftCell[] = [];
  const classSlot = new Map(classColumns.map((c, i) => [c.index, slotOf(i)]));
  for (const { i, day } of dayRowIndexes) {
    const row = rows[i];
    for (const c of classColumns) {
      const cell = row[c.index];
      if (!cell || cell.span === 0 || !cell.text.trim() || breakWord.test(cell.text) && !/lab/i.test(cell.text)) continue;
      const covered = columns.filter(x => x.index >= c.index && x.index < c.index + Math.max(1, cell.span));
      if (covered.some(x => x.kind === "break")) { notes.push(`A class on ${["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day]} runs across a break in the file; it is kept to one period.`); }
      const span = covered.some(x => x.kind === "break") ? 1 : covered.filter(x => x.kind === "class").length || 1;
      const entries: DraftEntry[] = cellEntries(cell.text).map(e => {
        const split = withTeacher(e.text), text = split?.subject ?? e.text, inCell = split?.names ?? e.hints;
        const whole = legendFor(text), firstWord = text.split(/\s+/)[0] ?? "";
        const found = whole ?? (firstWord !== text ? legendFor(firstWord) : null);
        const item = found === "ambiguous" ? null : found;
        const subject = found === "ambiguous" ? null : subjectFor(text, item) ?? (item ? null : subjectFor(firstWord, null));
        let subjectValue = subject?.id ?? "";
        if (!subject && item) {
          const key = subjectKey(item.code, item.title);
          if (!fileSubjects.some(s => s.key === key)) fileSubjects.push({ key, code: item.code, name: item.title, teachers: item.faculty, add: true });
          subjectValue = `new:${key}`;
        }
        // Teacher: the subject's only teacher, else the one person the file's names or initials point to.
        const hints = inCell.length ? inCell : item ? [...item.faculty, ...item.initials] : [];
        const named = [...new Map(hints.map(staffBy).filter((t): t is Teacher => !!t).map(t => [t.id, t])).values()];
        let teacher = "";
        // A name or initials in the file that don't fit the subject's teacher mean someone else teaches it: never assume.
        const fits = (t: Teacher) => hints.some(h => { const k = personKeys(h), own = personKeys(t.name); return (k.full && k.full === own.full) || h.trim().toUpperCase() === own.initials; });
        if (subject?.teachers.length === 1 && (!hints.length || fits(subject.teachers[0]))) teacher = subject.teachers[0].id;
        else if (named.length === 1) teacher = named[0].id;
        else if (subject && named.length > 1) { const both = named.filter(t => subject.teachers.some(x => x.id === t.id)); if (both.length === 1) teacher = both[0].id; }
        const hintNames = split ? split.names : item?.faculty.length ? item.faculty : e.hints;
        // A teacher the file names who matches no College OS account yet: the class keeps their name until they join.
        // When the names fit more than one account, the person chooses instead.
        const anyone = hints.some(h => ctx.staff.some(t => { const k = personKeys(h), own = personKeys(t.name); return (k.full && k.full === own.full) || h.trim() === own.initials; }));
        // Words in brackets without "Prof." or "Dr." may not be a name at all ("Extra Class"), so those are asked about.
        const surely = !split || titleWords.test(split.names[0].split(/[\s.]/)[0]);
        if (!teacher && hintNames.length && !anyone && surely) teacher = `${PENDING}${hintNames.join(" / ").slice(0, 120)}`;
        let batch = "";
        if (e.batch) {
          const found = ctx.batches.filter(b => norm(b.name) === norm(e.batch!) || norm(b.name) === `batch${e.batch!.slice(1)}` || norm(b.name).endsWith(e.batch!.slice(1)) && norm(b.name).replace(/\d+$/, "") === "batch");
          if (found.length === 1) batch = found[0].id;
          else {
            const key = norm(e.batch);
            if (!fileBatches.some(b => b.key === key)) fileBatches.push({ key, name: e.batch, add: true });
            batch = `new:${key}`;
          }
        }
        return { text: e.text || cell.text, subject: subjectValue, teacher, batch, room: "", skip: false, teacherHint: teacher && pendingName(teacher) === null ? "" : hintNames.join(" / ") };
      });
      cells.push({ day, slot: classSlot.get(c.index)!, span, entries });
    }
  }
  // A subject with no teacher in College OS yet, whose teacher the file writes in only some of its cells.
  const all = cells.flatMap(c => c.entries);
  for (const e of all) {
    if (!e.subject || e.teacher || e.teacherHint || ctx.subjects.find(s => s.id === e.subject)?.teachers.length) continue;
    const listed = [...new Set(all.filter(x => x.subject === e.subject && x.teacher).map(x => x.teacher))];
    if (listed.length === 1) e.teacher = listed[0];
  }
  if (!cells.length) return { error: "The timetable in this file has no classes in it." };
  if (classColumns.length > collegeClass.length && !filePeriods) notes.push(`The file has ${classColumns.length} periods but the college has ${collegeClass.length}. Classes in the extra periods can't be placed.`);
  return { version: 1, fileName, tables: tables.map((t, i) => t.title || `Table ${i + 1}`), table, periods: ctx.periods, filePeriods,
    useFilePeriods: filePeriods !== null, cells, subjects: fileSubjects, batches: fileBatches, room, notes };
}

/** What still needs a choice in an entry, in plain words; empty when it is ready to save. */
export function entryProblems(entry: DraftEntry, cell: DraftCell, draft: Pick<Draft, "subjects" | "batches">): string[] {
  if (entry.skip) return [];
  const problems: string[] = [];
  const newSubject = entry.subject.startsWith("new:") ? draft.subjects.find(s => `new:${s.key}` === entry.subject) : null;
  if (!entry.subject || (entry.subject.startsWith("new:") && !newSubject?.add)) problems.push("Pick the subject");
  if (!entry.teacher || pendingName(entry.teacher) === "") problems.push("Pick the teacher");
  const newBatch = entry.batch.startsWith("new:") ? draft.batches.find(b => `new:${b.key}` === entry.batch) : null;
  if (entry.batch.startsWith("new:") && !newBatch?.add) problems.push("Pick the lab batch");
  if (cell.entries.filter(e => !e.skip).length > 1 && !entry.batch) problems.push("Two classes at the same time need a lab batch each");
  return problems;
}
