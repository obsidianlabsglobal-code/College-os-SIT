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
import { waitingRolls } from "./more-answers";
import { pages } from "./places";
import { fillParams, type FormName } from "./prefill";
import { namesSubject, understand, type Choice, type Details } from "./understand";

// The ask box's server side: one understanding step (./understand.ts, no model and no network), then the records of this person's own
// workspace. Every record comes from the reader of the page it is on. Asking changes nothing: a form opens filled in and the person sends it.
export type AskItem = { key: string; title: string; detail: string; href: string; /** The details that were understood, in words. */ known: string[] };
export type AskResult = { /** A clear match, or a question back with the best choices. */ sure: boolean; lead: string; answer: (Omit<Answer, "link"> & { link: { label: string; href: string } }) | null;
  /** The clear match, when it is a page or a form: what pressing Enter opens. */ first: AskItem | null;
  do: AskItem[]; pages: AskItem[]; records: (AskItem & { kind: string })[]; didYouMean: string | null };

export const askInput = z.string().trim().min(2).max(200);
const nothing: AskResult = { sure: false, lead: "", answer: null, first: null, do: [], pages: [], records: [], didYouMean: null };
const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const dayWords = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const dayText = (day: string) => dayWords.format(new Date(`${day}T12:00:00Z`));
const clock = (time: string) => { const [h, m] = time.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };

/** Opens a page of this workspace with its details, keeping the page's own anchor last. */
function address(path: string, workspace: string, extra: [string, string][] = []) {
  const [front, anchor] = path.split("#"), [base, own] = front.split("?"), params = new URLSearchParams(workspace);
  for (const [key, value] of [...new URLSearchParams(own), ...extra]) params.set(key, value);
  return `${base}?${params}${anchor ? `#${anchor}` : ""}`;
}

/** The one room, or the one class or subject, whose name holds what was said; nothing when several do. */
const only = <T extends { name: string }>(list: T[], fits: (name: string) => boolean) => { const found = list.filter(x => fits(x.name)); return found.length === 1 ? found[0] : undefined; };

async function open(scope: Scope, choice: Choice, workspace: string, rows: { rooms?: { id: string; name: string }[]; audiences?: { id: string; name: string }[]; rolls?: Awaited<ReturnType<typeof waitingRolls>>; timezone: string; now: Date }): Promise<AskItem> {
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
      const at = (c: { start: Date }) => new Intl.DateTimeFormat("en-IN", { timeZone: rows.timezone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(c.start);
      if (roll) { known.push(`${roll.course}, ${roll.section}`, at(roll)); return { ...item(choice.path, [], "Open the roll sheet of this class"), href: rollSheetHref(scope, roll.id) }; }
      if (rolls.length) { known.push(`${rolls.length} classes wait. Choose one`); return { ...item(choice.path), href: rollSheetHref(scope) }; }
      return item(choice.path, [], said ? `No class of ${said} is waiting for attendance. See all your classes` : choice.hint);
    }
    case "do:certificate": if (d.purpose) known.push(`For ${d.purpose.toLowerCase()}`); return form("/requests#ask-title", "certificate", { purpose: d.purpose });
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

/** Reads what was typed or said. `fees`: whether this person has the fees preview. A person without this workspace gets nothing. */
export async function ask(scope: Scope, raw: unknown, { fees = false, now = new Date() }: { fees?: boolean; now?: Date } = {}): Promise<AskResult> {
  const words = askInput.parse(raw);
  const { rows: [place] } = await db.query<{ timezone: string; today: string }>(`SELECT i.timezone,to_char(now() AT TIME ZONE i.timezone,'YYYY-MM-DD') AS today FROM institution i
    WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")})`,
  [scope.institution, scope.account, scope.role]);
  if (!place) return nothing;
  const own = [...new Set((await offerings(scope)).filter(o => !o.retired && o.phase === "current").map(o => o.course))];
  const attendance = scope.role === "student" && attendanceQuestion(words) !== null && await isAttendanceQuestion(scope, words);
  const u = understand(words, { role: scope.role, today: place.today, subjects: own, attendance, fees });
  const workspace = new URLSearchParams({ institution: scope.institution, role: scope.role }).toString();
  const wants = (key: string) => u.choices.some(c => c.key === key);
  // "Control systems" also holds a word of "Signals and Systems": the subject that more of the words name is the one that was said.
  const said = own.map(name => ({ name, hits: u.words.filter(x => !x.meaning && namesSubject(x.word, [name])).length })), most = Math.max(1, ...said.map(x => x.hits));
  const subjects = said.filter(x => x.hits === most).map(x => x.name);
  const [first] = u.choices, looksForRecord = !u.sure || first?.type === "page";
  const [answer, rooms, targets, rolls, found] = await Promise.all([
    u.sure && first.type === "answer" ? answerFor(scope, first, { timezone: place.timezone, today: place.today, now, words, subjects }) : null,
    wants("do:book_room") ? bookableRooms(scope) : [], wants("do:notice") ? audiences(scope) : [],
    wants("do:take_attendance") ? waitingRolls(scope, place.today, u.choices.find(c => c.key === "do:take_attendance")!.details.section) : [],
    // A clear ask to do something, or a question with an answer, needs no list of records under it.
    looksForRecord ? search(scope, (u.names.length ? u.names.join(" ") : words).slice(0, 120)).catch(error => { if ((error as Error).name === "ZodError") return { hits: [] as SearchHit[], didYouMean: null }; throw error; }) : { hits: [] as SearchHit[], didYouMean: null },
  ]);
  const items = await Promise.all(u.choices.map(c => open(scope, c, workspace, { rooms, audiences: targets, rolls, timezone: place.timezone, now })));
  const typed = u.choices.map((c, i) => ({ c, item: items[i] }));
  const goto = typed.filter(x => x.c.type !== "do").map(x => x.item), shown = new Set(goto.map(p => p.href));
  // The office's own related words reach pages through the search box's page names; only pages this role has are added.
  const mine = new Set(pages.filter(p => p.roles.includes(scope.role)).map(p => p.path.split("#")[0]));
  for (const hit of found.hits.filter(h => h.kind === "Go to" && mine.has(h.path.split("#")[0])).slice(0, 2)) { const href = address(hit.path, workspace); if (!shown.has(href) && goto.length < 4 && !u.sure) { shown.add(href); goto.push({ key: `page:${hit.path}`, title: hit.title, detail: "Open the page", href, known: [] }); } }
  const records = found.hits.filter(h => h.kind !== "Go to").slice(0, 12).map((h, i) => ({ key: `record:${i}`, kind: h.kind, title: h.title, detail: h.detail, href: address(h.path, workspace), known: [] }));
  const any = u.choices.length + goto.length + records.length > 0;
  return {
    sure: u.sure, first: u.sure && first.type !== "answer" ? items[0] : null,
    lead: u.sure ? "" : u.choices.length + goto.length ? "I'm not sure what you want. Did you mean one of these?" : records.length ? "" : any ? "" : "I don't know that one. Try a page name, a person, or words like “apply leave Friday” or “my attendance”.",
    answer: answer && { ...answer, link: { label: answer.link.label, href: address(answer.link.path, workspace) } },
    do: typed.filter(x => x.c.type === "do").map(x => x.item), pages: goto.filter(p => !(answer && p.key === first.key)), records, didYouMean: any ? null : found.didYouMean,
  };
}
export type { Choice, Details };
