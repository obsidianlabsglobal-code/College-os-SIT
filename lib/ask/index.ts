import { z } from "zod";
import { attendanceQuestion } from "../aura/attendance-question";
import { isAttendanceQuestion } from "../aura/attendance-answer";
import { offerings } from "../assignments";
import { noticeSections, noticeTargets } from "../connected";
import { db } from "../db";
import { bookableRooms } from "../operations";
import { pickClass, rollSheetHref } from "../roll-entry";
import type { Scope } from "../scope";
import { search, type SearchHit } from "../search";
import { notSuspendedSql } from "../suspension-sql";
import { answerFor, type Answer } from "./answers";
import { dayWriter } from "./dates";
import { waitingRolls } from "./more-answers";
import { openAbsences, ownStudent, type Absence } from "./standing-answers";
import { pages } from "./places";
import { fillParams, type FormName } from "./prefill";
import { spelledOut } from "./words";
import { workByName } from "./work-answers";
import { understand, type Choice, type Details } from "./understand";

// The ask box's server side: one understanding step (./understand.ts, no model and no network), then the records of this person's own
// workspace. Every record comes from the reader of the page it is on. Asking changes nothing: a form opens filled in and the person sends it.
export type AskItem = { key: string; title: string; detail: string; href: string; /** The details that were understood, in words. */ known: string[] };
export type AskResult = { /** A clear match, or a question back with the best choices. */ sure: boolean; lead: string; answer: (Omit<Answer, "link"> & { link: { label: string; href: string } }) | null; /** The answer to the second question, when two were asked in one line. */ also: AskResult["answer"];
  /** The clear match, when it is a page or a form: what pressing Enter opens. */ first: AskItem | null;
  do: AskItem[]; pages: AskItem[]; records: (AskItem & { kind: string })[]; didYouMean: string | null };

export const askInput = z.string().trim().min(2).max(200);
const nothing: AskResult = { sure: false, lead: "", answer: null, also: null, first: null, do: [], pages: [], records: [], didYouMean: null };
const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const clock = (time: string) => { const [h, m] = time.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };

/** Opens a page of this workspace with its details, keeping the page's own anchor last. */
function address(path: string, workspace: string, extra: [string, string][] = []) {
  const [front, anchor] = path.split("#"), [base, own] = front.split("?"), params = new URLSearchParams(workspace);
  for (const [key, value] of [...new URLSearchParams(own), ...extra]) params.set(key, value);
  return `${base}?${params}${anchor ? `#${anchor}` : ""}`;
}

/** The one room, or the one class or subject, whose name holds what was said; nothing when several do. */
const only = <T extends { name: string }>(list: T[], fits: (name: string) => boolean) => { const found = list.filter(x => fits(x.name)); return found.length === 1 ? found[0] : undefined; };

async function open(scope: Scope, choice: Choice, workspace: string, rows: { absences?: Absence[]; rooms?: { id: string; name: string }[]; audiences?: { id: string; name: string }[]; rolls?: Awaited<ReturnType<typeof waitingRolls>>; timezone: string; today: string; now: Date }): Promise<AskItem> {
  const { day: dayText, moment } = dayWriter(rows.today, rows.timezone);
  const d = choice.details, known: string[] = [], item = (path: string, extra: [string, string][] = [], detail = choice.hint): AskItem => ({ key: choice.key, title: choice.label, detail, href: address(path, workspace, extra), known });
  const form = (path: string, name: FormName, values: Parameters<typeof fillParams>[1], more: [string, string][] = []) => item(path, [...more, ...fillParams(name, values)]);
  if (d.from) known.push(d.to && d.to !== d.from ? `${dayText(d.from)} to ${dayText(d.to)}` : dayText(d.from));
  if (d.half) known.push("Half day");
  switch (choice.key) {
    case "do:leave": case "do:letter": {
      if (d.kind) known.push({ casual: "Casual leave", earned: "Earned leave", duty: "On duty" }[d.kind]);
      const values = { from: d.from, to: d.to ?? d.from, half: d.half, kind: d.kind };
      return choice.path === "/leave" ? form("/leave#ask-title", "leave", values) : form("/letters#letter-setup", "letter", { from: d.from, to: d.to ?? d.from, kind: choice.key === "do:leave" ? "leave" : "permission" });
    }
    // The class that was named, or the only one that can be meant, opens at its roll sheet. Two that fit are left to the teacher.
    case "do:take_attendance": {
      const rolls = rows.rolls ?? [], roll = pickClass(rolls, rows.now) ?? undefined, said = d.section?.toUpperCase();
      if (roll) { known.push(`${roll.course}, ${roll.section}`, moment(roll.start)); return { ...item(choice.path, [], "Open the roll sheet of this class"), href: rollSheetHref(scope, roll.id) }; }
      if (rolls.length) { known.push(`${rolls.length} classes wait. Choose one`); return { ...item(choice.path), href: rollSheetHref(scope) }; }
      return item(choice.path, [], said ? `No class of ${said} is waiting for attendance. See all your classes` : choice.hint);
    }
    // One absence fits what was said: its class opens at the correction form. The teacher of the class decides.
    case "do:correction": {
      const list = rows.absences ?? [], [one] = list;
      if (list.length === 1) { known.push(one.course, moment(one.start)); return { ...item("/timetable#class-details", [["session", one.id], ["fill", "correction"]], "Opens this class with the request started. Your teacher decides"), key: `do:correction:${one.id}` }; }
      return item("/timetable#corrections", d.date ? [["day", d.date], ["view", "day"]] : []);
    }
    case "do:certificate": if (d.purpose) known.push(`For ${d.purpose.toLowerCase()}`); return form("/requests#ask-title", "certificate", { purpose: d.purpose });
    case "do:details": return form("/requests#ask-title", "request", { title: d.title, purpose: d.purpose });
    case "do:request": return form("/requests#ask-title", "request", { title: d.title });
    case "do:repair": if (d.title) known.push(d.title); return form("/cases#open-title", "case", { title: d.title }, [["kind", "facility"]]);
    // What a person writes about these stays out of the address: the form opens empty.
    case "do:safety": return item("/cases?kind=safety#open-title");
    case "do:grievance": return item("/cases?kind=grievance#open-title");
    case "do:lost": return item("/cases?kind=lost_and_found#open-title");
    case "do:bus_problem": return item("/cases?kind=transport_incident#open-title");
    case "page:/facilities": case "do:book_room": {
      if (choice.type === "page") return item(choice.path);
      const said = d.room, number = said ? squash(said) : "", room = said ? only(rows.rooms ?? [], name => { const words = name.toLowerCase().split(/[^a-z0-9]+/); return squash(name).endsWith(number) && (words.includes(number) || squash(name) !== number && /[a-z]/.test(number)) || words.includes(number); }) : undefined;
      if (room) known.push(room.name); if (d.date) known.push(dayText(d.date)); if (d.time) known.push(clock(d.time)); if (d.people) known.push(`${d.people} people`); if (d.minutes) known.push(`${d.minutes} minutes`);
      return form("/facilities#book-title", "book", { date: d.date, time: d.time, people: d.people, minutes: d.minutes, purpose: d.purpose }, [...(room ? [["room", room.id] as [string, string]] : []), ...(room && d.date ? [["date", d.date] as [string, string]] : [])]);
    }
    case "do:notice": {
      const target = d.section ? only(rows.audiences ?? [], name => name.split(" · ").some(part => squash(part).endsWith(squash(d.section!)))) : undefined;
      const title = d.title ? d.date ? `${d.title} on ${dayText(d.date)}` : d.title : undefined;
      if (target) known.push(target.name); else if (d.section) known.push(`${d.section.toUpperCase()}: choose it on the form`);
      if (title) known.push(title);
      return form("/notices#create-title", "notice", { title, audience: target?.id });
    }
    case "page:/timetable": if (d.date) { known.push(dayText(d.date)); return item("/timetable#class-schedule", [["day", d.date], ["view", "day"]]); } return item(choice.path);
  }
  return item(choice.path);
}

/** The audiences this person may write to, as the notice form names them. */
async function audiences(scope: Scope) {
  const [targets, sections] = await Promise.all([noticeTargets(scope), noticeSections(scope)]);
  return [...targets.map(t => ({ id: `${scope.role === "faculty" ? "offering" : "department"}:${t.id}`, name: t.name })), ...sections.map(s => ({ id: `section:${s.id}`, name: s.name }))];
}

/** Two questions in one line ("is my bonafide ready and when does the library close"): the two halves. Which of them stand alone is for `ask` to say. */
const halves = (words: string) => [...words.matchAll(/\s+(?:and also|and|aur|mattu|also|plus)\s+|\s*[?;.!]+\s+|\s*,\s+/gi)].map(m => [words.slice(0, m.index).trim(), words.slice(m.index + m[0].length).trim()]).filter(([a, b]) => a.length > 2 && b.length > 2);

/** Reads what was typed or said. `fees`: whether this person has the fees preview. A person without this workspace gets nothing. */
export async function ask(scope: Scope, raw: unknown, { fees = false, now = new Date(), whole = false }: { fees?: boolean; now?: Date; /** One half of a line that was cut in two is never cut again. */ whole?: boolean } = {}): Promise<AskResult> {
  const words = askInput.parse(raw);
  const { rows: [place] } = await db.query<{ timezone: string; today: string }>(`SELECT i.timezone,to_char(now() AT TIME ZONE i.timezone,'YYYY-MM-DD') AS today FROM institution i
    WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")})`,
  [scope.institution, scope.account, scope.role]);
  if (!place) return nothing;
  const own = [...new Set((await offerings(scope)).filter(o => !o.retired && o.phase === "current").map(o => o.course))];
  const attendance = scope.role === "student" && attendanceQuestion(words) !== null && await isAttendanceQuestion(scope, words);
  const u = understand(words, { role: scope.role, today: place.today, subjects: own, attendance, fees });
  if (!whole && scope.role !== "driver") {
    const one = (text: string) => understand(text, { role: scope.role, today: place.today, subjects: own, fees }), solid = (x: typeof u) => x.sure && x.choices[0].type === "answer" && !x.otherSubject;
    for (const [a, b] of halves(words)) {
      // "Maths marks and attendance": the subject that stands once belongs to both.
      const [x, y] = [one(a), one(b)], [sx, sy] = [x, y].map(r => r.choices[0]?.details.subjects ?? []), short = (t: string) => t.split(/\s+/).length <= 2, first = short(a) && !sx.length && sy.length === 1 ? `${a} ${sy[0]}` : a, second = short(b) && !sy.length && sx.length === 1 ? `${b} ${sx[0]}` : b;
      if (!solid(x) && !solid(y) || x.choices[0]?.key === y.choices[0]?.key) continue;
      // "Can I skip maths and physics tomorrow" is one question; missing classes stands beside another only when that one is about something else.
      if ([x, y].some(r => r.choices[0]?.key === "answer:miss") && [x, y].some(r => !r.sure || /^answer:(?:next_class|day_classes|attendance|teacher|classes_left)$/.test(r.choices[0].key))) continue;
      if (solid(x) && solid(y)) { const [p, r] = await Promise.all([ask(scope, first, { fees, now, whole: true }), ask(scope, second, { fees, now, whole: true })]); if (p.answer && r.answer) return { ...p, also: r.answer }; continue; }
      // Only one half is clear, and the line as a whole is not: that half is answered, and the other is said to be open.
      if (u.sure || u.likely || u.strange.length) continue;
      const [clear, open_] = solid(x) ? [a, b] : [b, a], [p, r] = await Promise.all([ask(scope, clear, { fees, now, whole: true }), ask(scope, open_, { fees, now, whole: true })]);
      if (p.answer) return { ...p, sure: false, lead: `Two questions. This answers “${clear.slice(0, 80)}”. I'm not sure about “${open_.slice(0, 80)}”.`, do: r.first?.key.startsWith("do:") ? [r.first] : r.do, pages: r.first && !r.first.key.startsWith("do:") ? [r.first] : r.pages, records: [] };
    }
  }
  const workspace = new URLSearchParams({ institution: scope.institution, role: scope.role }).toString();
  const wants = (key: string) => u.choices.some(c => c.key === key);
  // A subject of nobody here, or of other students: said plainly, and never answered with the figures of all their subjects.
  const notTheirs = u.otherSubject && u.choices[0]?.type === "answer" && u.choices[0].key !== "answer:hod" ? own.length ? `No subject of yours is called “${u.otherSubject}” here. Yours are ${own.slice(0, 8).join(", ")}.` : "You are not on any subject here yet." : "";
  // "Ravi's attendance", from a teacher: a student of their own classes, or nobody.
  const about = scope.role === "faculty" && u.words.some(w => ["ATTENDANCE", "SHORTAGE", "PERCENT", "ABSENT"].includes(w.meaning ?? "")) && !u.words.some(w => ["TAKE", "ENTER", "ADD", "SEND"].includes(w.meaning ?? "")) ? u.words.filter(w => !w.meaning && /^\p{L}{3,}$/u.test(w.word)).map(w => w.word) : [];
  const person = about.length && about.length <= 3 ? await ownStudent(scope, about) : null;
  const aboutWork = !u.sure && u.strange.length > 0 && u.strange.length <= 3 && (/\b(?:check|checked|correct|corrected|sent|submitted|due|given)\b/i.test(spelledOut(words.toLowerCase())) || u.words.some(w => ["MARKS", "ASSIGNMENT", "SUBMIT", "GRADE", "PENDING", "DATE", "RECORDBOOK", "RESULT", "STATUS"].includes(w.meaning ?? "")));
  const named = aboutWork ? await workByName(scope, u.strange, spelledOut(words.toLowerCase()), { today: place.today, timezone: place.timezone }) : null;
  const [first] = u.choices, likely = u.likely && !notTheirs && !person, looksForRecord = !u.sure && !likely || first?.type === "page";
  const correcting = u.choices.find(c => c.key === "do:correction");
  const [answered, rooms, targets, rolls, absences, found] = await Promise.all([
    (u.sure || likely) && !notTheirs && first.type === "answer" ? answerFor(scope, first, { timezone: place.timezone, today: place.today, now, words: spelledOut(words.toLowerCase()), subjects: first.details.subjects ?? [] }) : null,
    wants("do:book_room") ? bookableRooms(scope) : [], wants("do:notice") ? audiences(scope) : [],
    wants("do:take_attendance") ? waitingRolls(scope, place.today, u.choices.find(c => c.key === "do:take_attendance")!.details.section) : [],
    correcting ? openAbsences(scope, correcting.details.subjects ?? [], correcting.details.date) : [],
    // A clear ask to do something, or a question with an answer, needs no list of records under it.
    looksForRecord ? search(scope, (u.names.length ? u.names.join(" ") : words).slice(0, 120)).catch(error => { if ((error as Error).name === "ZodError") return { hits: [] as SearchHit[], didYouMean: null }; throw error; }) : { hits: [] as SearchHit[], didYouMean: null },
  ]);
  const rows = { rooms, audiences: targets, rolls, timezone: place.timezone, today: place.today, now };
  // Several absences fit "I was present": each is a choice of its own, three at most. None fits: that is the answer.
  const several = !named && first?.key === "do:correction" && u.sure && absences.length > 1, sure = Boolean(person?.answer ?? named) || u.sure && !several && !notTheirs;
  const none = first?.key === "do:correction" && u.sure && !absences.length ? correctionNone(correcting!.details, dayWriter(place.today, place.timezone).day) : null;
  const answer = person?.answer ?? named ?? none ?? answered;
  const items = several ? await Promise.all(absences.slice(0, 3).map(a => open(scope, first, workspace, { ...rows, absences: [a] }))) : await Promise.all(u.choices.map(c => open(scope, c, workspace, { ...rows, absences })));
  // Beside a clear answer or form only a near second reading stands, and never the page the answer already opens.
  const page = (path: string) => path.split(/[?#]/)[0], near = (c: Choice) => !sure || c === first || c.score >= Math.min(0.9, first.score) - 0.2 && page(c.path) !== page(answer?.link.path ?? first.path);
  const typed = several ? items.map(item => ({ c: first, item })) : u.choices.map((c, i) => ({ c, item: items[i] })).filter(x => !person?.answer && !named && near(x.c));
  const goto = typed.filter(x => x.c.type !== "do").map(x => x.item), does = typed.filter(x => x.c.type === "do" && !(none && x.c.key === "do:correction")).map(x => x.item), shown = new Set(goto.map(p => p.href));
  // The office's own related words reach pages through the search box's page names; only pages this role has are added, and never past three choices.
  const mine = new Set(pages.filter(p => p.roles.includes(scope.role)).map(p => p.path.split("#")[0]));
  if (!sure) for (const hit of found.hits.filter(h => h.kind === "Go to" && mine.has(h.path.split("#")[0]))) { const href = address(hit.path, workspace); if (!shown.has(href) && goto.length + does.length < 3) { shown.add(href); goto.push({ key: `page:${hit.path}`, title: hit.title, detail: "Open the page", href, known: [] }); } }
  // Never a wall: three records beside a choice, and six when a name was looked up and nothing else fits.
  const records = person?.answer || named ? [] : found.hits.filter(h => h.kind !== "Go to").slice(0, goto.length + does.length ? 3 : 6).map((h, i) => ({ key: `record:${i}`, kind: h.kind, title: h.title, detail: h.detail, href: address(h.path, workspace), known: [] }));
  const any = typed.length + goto.length + records.length > 0;
  return {
    sure, first: sure && !answer && first.type !== "answer" ? items[0] : null,
    lead: sure ? "" : several ? "Which class was it? Choose it and the request opens." : notTheirs ? notTheirs : person ? person.many.length ? `Several of your students fit: ${person.many.slice(0, 5).join(", ")}. Type the full name.` : "No student in your classes has that name." : answered && likely ? `I'm not certain, but I read this as: ${asRead(first, dayWriter(place.today, place.timezone).day)}.` : typed.length + goto.length ? `${heard(u, dayWriter(place.today, place.timezone).day)}I'm not sure what you want. Did you mean one of these?` : records.length ? "" : any ? "" : "I don't know that one. Try a page name, a person, or words like “apply leave Friday” or “my attendance”.",
    answer: answer && { ...answer, link: { label: answer.link.label, href: address(answer.link.path, workspace) } },
    do: does, pages: goto.filter(p => !(answered && p.key === first.key)), also: null, records,
    // A name that was typed wrong is offered again. A sentence is never "corrected" into words of other records: "phone number" is no bus stop.
    didYouMean: any || u.words.length > 3 || u.words.some(w => w.meaning && w.meaning !== "FILLER") ? null : found.didYouMean,
  };
}
/** What a choice is about, in words: the page or answer, the subject and the day. */
const asRead = (c: Choice, day: (d: string) => string) => [c.label[0].toLowerCase() + c.label.slice(1), ...c.details.subjects ?? [], ...c.details.date ?? c.details.from ? [day((c.details.date ?? c.details.from)!)] : []].join(", ");
/** What was understood of a question that is asked back, and the words that were not. */
function heard(u: ReturnType<typeof understand>, day: (d: string) => string) {
  const d = u.choices[0]?.details ?? {}, got = [...d.subjects ?? [], ...d.date ?? d.from ? [day((d.date ?? d.from)!)] : []].join(", "), not = [...new Set(u.strange)].slice(0, 3).map(w => `“${w}”`).join(" and ");
  return not ? `${got ? `I understood ${got}, but not ${not}` : `I don't know ${not}`}. ` : got ? `I understood ${got}. ` : "";
}
/** "I was present but marked absent", where no absence of theirs fits what was said. */
function correctionNone(d: Details, dayText: (day: string) => string): Answer {
  return { title: "Attendance correction", summary: `No absence is recorded for you${d.subjects?.length ? ` in ${d.subjects.join(" or ")}` : ""}${d.date ? ` on ${dayText(d.date)}` : ""}, so there is nothing to correct.`, items: [], source: "Your recorded attendance", notes: ["A class shows here after your teacher marks it."],
    link: d.date ? { label: "Open that day", path: `/timetable?day=${d.date}&view=day#class-schedule` } : { label: "Open My academics", path: "/academics" } };
}
export type { Choice, Details };
