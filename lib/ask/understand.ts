import type { Role } from "../scope";
import { attendanceQuestion } from "../aura/attendance-question";
import { readDates } from "./dates";
import { answers, forms, pages, type Place } from "./places";
import { normal, read, weight, type Read } from "./words";

// One understanding step for everything a person can type or say. Pure: no database, no model, no network. It only names a page, a form
// with the details that were said, or an answer College OS already works out; lib/ask/index.ts checks access and reads the records, and the
// person presses the button. When the words fit nothing well, it says so instead of choosing (`sure` is false).

export type Details = { from?: string; to?: string; half?: boolean; kind?: "casual" | "earned" | "duty"; room?: string; section?: string; date?: string; time?: string;
  people?: number; minutes?: number; title?: string; purpose?: string };
export type Choice = { key: string; type: "page" | "do" | "answer"; path: string; label: string; hint: string; score: number; details: Details };
export type Understanding = { sure: boolean; choices: Choice[]; words: Read[];
  /** What is left when the small words are taken away, for looking up a record by name. */
  names: string[] };
export type Setting = { role: Role; today: string; /** The person's own subjects, so "control" is a subject and not an unknown word. */ subjects?: readonly string[];
  /** False when the attendance reader has looked and the question names none of the person's subjects. */
  attendance?: boolean; fees?: boolean };

const kinds: Record<string, Details["kind"]> = { CASUAL: "casual", EARNED: "earned", DUTY: "duty" };
/** Words that turn an ask around. College OS never guesses what to undo, so these always stop a sure choice. */
const turns = new Set(["NOT", "CANCEL", "DELETE", "REJECT"]);
const stateChange = /^(ADD|SEND|ENTER|TAKE|APPROVE|UPLOAD|ASSIGN|IMPORT|CHANGE)$/;

const sectionWords = /(?:^|\s)(?:(\d)(?:\s?(?:st|nd|rd|th))?\s?(?:sem|semester)\s)?(eee|ece|cse|ise|mech|civil|aiml|ec|ee|cs|cv)[\s-]?([a-f])(?=\s|$)(?:\s(?:section|sec|class))?/;
const roomWords = /(?:^|\s)((?:room|rm|hall|classroom)(?: no| number)? ([a-z]?-?\d{2,4}[a-z]?)|lab(?: no| number)? (\d{1,3}[a-z]?)|([a-z]?\d{3}[a-z]?))(?=\s|$)(?! (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|am|pm|people|students|days|classes))/;

const subjectLetters = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !/^(and|of|the|for|in|to|with)$/.test(w));
/** Whether this word points to one of these subjects: a word of its name, the start of one, or its first letters. */
export function namesSubject(word: string, subjects: readonly string[]) {
  return word.length >= 2 && subjects.some(name => { const parts = subjectLetters(name); return parts.some(p => p === word || word.length >= 4 && p.startsWith(word)) || parts.map(p => p[0]).join("") === word; });
}

/** Scores one phrase against the words: how much of what was said it explains. Zero when a meaning it needs isn't there. */
function fit(phrase: string, said: Map<string, number>, total: number, free: boolean) {
  let explained = 0;
  for (const item of phrase.split(" ")) {
    const optional = item.endsWith("?"), name = optional ? item.slice(0, -1) : item;
    if (name === "KIND") { const kind = ["CASUAL", "EARNED", "MEDICAL", "DUTY"].filter(k => said.has(k)); if (kind.length) explained += kind.reduce((n, k) => n + said.get(k)!, 0); else if (!optional) return { score: 0, explained: 0 }; continue; }
    const value = said.get(name);
    if (value !== undefined) explained += value; else if (!optional) return { score: 0, explained: 0 };
  }
  const unknown = free ? (said.get("?") ?? 0) * 0.85 : 0;
  return { score: total ? Math.min(1, (explained + unknown) / total) : 0, explained };
}

export function understand(text: string, setting: Setting): Understanding {
  const lower = normal(text).slice(0, 300), { role, today } = setting;
  // Class names and rooms first: "eee a" and "lab 3" are places, not words to weigh.
  const section = sectionWords.exec(lower), place = roomWords.exec(section ? lower.replace(section[0], " ") : lower);
  const letter = section ? null : /(?:^|\s)(section [a-f])(?=\s|$)/.exec(lower);
  const label = section ? `${section[2]} ${section[3]}` : letter?.[1], room = place ? place[2] ?? place[4] ?? `lab ${place[3]}` : undefined;
  let rest = section ? lower.replace(section[0], " ") : letter ? lower.replace(letter[1], " ") : lower;
  if (place) rest = rest.replace(place[1], place[2] ? "room" : place[3] ? "lab" : " ");
  const words = read(rest), { said, used } = readDates(words, today);
  const weights = new Map<string, number>(), names: string[] = [];
  words.forEach((item, i) => {
    if (used.has(i) || item.meaning === "FILLER") return;
    let meaning = item.meaning;
    if (!meaning && setting.subjects && namesSubject(item.word, setting.subjects)) meaning = "SUBJECT";
    if (!meaning) { if (/^(st|nd|rd|th|day|days|week|weeks|month|months|\d+)$/.test(item.word)) return; weights.set("?", (weights.get("?") ?? 0) + 1); names.push(item.word); return; }
    if (meaning !== "SHOW" && meaning !== "WANT") names.push(item.word);
    // The same meaning twice ("bus transport") is said once.
    if (!weights.has(meaning)) weights.set(meaning, weight(meaning) * (item.slip ? 0.95 : 1));
  });
  if (words.some((x, i) => used.has(i) && x.meaning === "TODAY")) weights.set("TODAY", 0.15);
  if (words.some((x, i) => used.has(i) && x.meaning === "TOMORROW")) weights.set("TOMORROW", 0.05);
  // Another named day ("friday", "2 jan"): a question about a day's classes needs to know that one was said.
  else if (said.from !== null && said.from !== today) weights.set("ONDAY", 0.05);
  const total = [...weights.values()].reduce((a, b) => a + b, 0), turned = [...weights.keys()].some(m => turns.has(m));

  const asked = said.from !== null || ["WANT", "APPLY", "LETTER", "HALF"].some(m => weights.has(m)) || Object.keys(kinds).some(m => weights.has(m));
  const found: (Choice & { explained: number })[] = [];
  const weigh = (list: Place[], type: Choice["type"], lift: number) => {
    for (const item of list) {
      if (!item.roles.includes(role)) continue;
      const best = item.when.map(phrase => fit(phrase, weights, total, item.free === "asked" ? asked : item.free ?? false)).sort((a, b) => b.score - a.score || b.explained - a.explained)[0];
      if (best.score > 0) found.push({ key: item.key, type, path: item.path, label: item.label, hint: item.hint, score: best.score + lift, explained: best.explained, details: {} });
    }
  };
  const day = said.from, otherDay = day !== null && day !== today || said.unclear;
  weigh(pages, "page", 0);
  if (setting.fees && role !== "faculty" && role !== "transport" && role !== "driver") weigh([{ key: "page:/fees", path: "/fees", label: "Fees and dues", hint: "What you have paid and still owe", roles: [role], when: ["FEES HOW? MY? STATUS?"] }], "page", 0.03);
  weigh(forms, "do", 0.02);
  weigh(answers, "answer", 0.01);

  // "Can I miss this class?" has its own reader, which also decides what it does not understand.
  // "How to take leave" is the leave form, and "any shortage" is the plain figure, unless missing classes is said as well.
  const plainAsk = !weights.has("MISS") && (weights.has("LEAVE") && weights.has("HOW") && !weights.has("ATTENDANCE") && !weights.has("PERCENT")
    || weights.has("SHORTAGE") && !weights.has("HOW") && !weights.has("WHAT") && !weights.has("HOWMUCH"));
  const question = role === "student" && setting.attendance !== false && !plainAsk ? attendanceQuestion(text) : null;
  // Without a class word it counts only when it names one of the person's subjects ("can i skip networks", not "can i skip breakfast").
  if (question) found.push({ key: "answer:miss", type: "answer", path: "/academics", label: "Your attendance if you miss class", hint: "Worked out from your own attendance",
    score: question.sure || setting.attendance || weights.has("SUBJECT") && !question.about ? 1.2 : 0.5, explained: 9, details: {} });

  const detailsFor = (key: string): Details => {
    const d: Details = {};
    if (key === "do:leave" || key === "do:letter") {
      if (said.from) d.from = said.from;
      if (said.to) d.to = said.to;
      if (said.half) { d.half = true; if (said.from) d.to = said.from; }
      const kind = Object.keys(kinds).find(k => weights.has(k)); if (kind) d.kind = kinds[kind];
    }
    if (key === "do:book_room") { if (said.from) d.date = said.from; if (said.time) d.time = said.time; if (said.people) d.people = said.people; if (said.minutes) d.minutes = said.minutes; const what = purpose(lower); if (what) d.purpose = what; }
    if (key === "do:book_room" || key === "do:repair") { if (room) d.room = room; }
    if (key === "do:repair") d.title = title(lower.replace(/^(?:please |pls |plz )?(?:i want to |want to |need to )?(?:report|complain about|complaint about|complaint)(?: that| a| an| the)? /, ""));
    if (key === "do:request" && weights.has("FEES")) d.title = "fees";
    if (key === "do:certificate") { const what = purpose(lower); if (what) d.purpose = what; }
    if (key === "do:notice" || key === "do:take_attendance" || key === "do:assignment" || key === "answer:absent_today") { if (label) d.section = label; }
    if (key === "do:notice" && weights.has("HOLIDAY")) { d.title = "Holiday"; if (said.from) d.date = said.from; }
    if (["page:/timetable", "answer:day_classes", "answer:changes", "answer:holiday", "answer:due_work"].includes(key) && said.from) d.date = said.from;
    return d;
  };
  const ranked = found.sort((a, b) => b.score - a.score || b.explained - a.explained || a.key.localeCompare(b.key));
  // A day other than today turns "who is absent" and "next class" into a look at that day, which is the timetable's.
  // Nothing here looks back, and "next week" is not today or tomorrow: an answer about another day would read as the answer to what was asked.
  const range = said.to !== null && said.to !== said.from, past = words.some((x, i) => used.has(i) && x.meaning === "YESTERDAY");
  const shown = ranked.filter(c => !(otherDay && (c.key === "answer:absent_today" || c.key === "answer:next_class")) && !(range && c.key === "answer:next_class")
    && !(said.unclear && c.key === "answer:changes") && !(past && ["answer:attendance", "answer:due_work", "answer:holiday", "answer:notices"].includes(c.key)));
  const unique = shown.filter((c, i) => shown.findIndex(o => o.key === c.key) === i);
  const [first, second] = unique;
  const close = second && first.score - second.score < 0.025 && second.explained >= first.explained && first.type !== "answer" && second.path !== first.path;
  // A short word read as a slip of the pen ("mach" for "match") is only ever a suggestion.
  const guess = words.some((x, i) => x.slip && x.word.length < 6 && weight(x.meaning!) === 1 && !used.has(i));
  const sure = Boolean(first) && !turned && first.score >= 0.78 && !close && !(guess && first.type !== "answer" && first.score < 1.2);
  return { sure, words, names, choices: unique.filter(c => c.score >= 0.34 && !(turned && stateChange.test(c.key))).slice(0, 3)
    .map(({ explained: _, ...c }) => { void _; return { ...c, score: Math.round(c.score * 100) / 100, details: detailsFor(c.key) }; }) };
}

/** What it is for: the words after "for", without a date. Only used for forms whose purpose the person would type anyway. */
function purpose(lower: string) {
  const after = /\bfor (?:a |an |the |my )?(?!\d|today|tomorrow|people)([a-z][a-z ]{2,80})$/.exec(lower)?.[1]?.replace(/\b(today|tomorrow|please|pls)\b/g, "").trim();
  return after ? after[0].toUpperCase() + after.slice(1) : undefined;
}
const title = (text: string) => { const t = text.replace(/\s+/g, " ").trim().slice(0, 140); return t ? t[0].toUpperCase() + t.slice(1) : undefined; };
