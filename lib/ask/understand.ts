import type { Role } from "../scope";
import { attendanceQuestion } from "../aura/attendance-question";
import { pastTense, plusDays, readDates } from "./dates";
import { answers, forms, pages, type Place } from "./places";
import { detailSaid, frames, ownOffice, quiet, type Heard } from "./frames";
import { asksHow, guideFor } from "./how-to";
import { daysSaid, givenSaid, markSaid, periodSaid, senderSaid, subjectSaid, testSaid, timeSaid, type Sender } from "./slots";
import { normal, read, weight, type Read } from "./words";

// One understanding step for everything a person can type or say. Pure: no database, no model, no network. It only names a page, a form
// with the details that were said, or an answer College OS already works out; lib/ask/index.ts checks access and reads the records, and the
// person presses the button. When the words fit nothing well, it says so instead of choosing (`sure` is false).

export type Details = { from?: string; to?: string; half?: boolean; kind?: "casual" | "earned" | "duty"; room?: string; section?: string; date?: string; time?: string;
  people?: number; minutes?: number; title?: string; purpose?: string;
  /** The person's own subjects that were named, the part of the day, which class of the day or test, and who a notice is from. */
  subjects?: string[]; at?: string; after?: string; before?: string; nth?: number | "first" | "last"; test?: string; sender?: Sender; who?: "hod" | "principal" | "classteacher"; /** Which guide answers a "how do I", and the words that name one thing of theirs. */ topic?: string; about?: string[]; festival?: string; fee?: string; department?: string;
  /** The question in the words of the attendance reader, where the person used others. */ ask?: string };
export type Choice = { key: string; type: "page" | "do" | "answer"; path: string; label: string; hint: string; score: number; details: Details };
export type Understanding = { sure: boolean; choices: Choice[]; words: Read[];
  /** What is left when the small words are taken away, for looking up a record by name. */
  names: string[];
  /** A subject that was named and is none of the person's own. */ otherSubject?: string;
  /** Not certain, but one answer is clearly nearest and nothing that was said is left over: it may be shown with how the question was read. */ likely: boolean;
  /** The words that nobody listed. */ strange: string[] };
export type Setting = { role: Role; today: string; /** The person's own subjects, so "control" is a subject and not an unknown word. */ subjects?: readonly string[];
  /** False when the attendance reader has looked and the question names none of the person's subjects. */
  attendance?: boolean; fees?: boolean };

const kinds: Record<string, Details["kind"]> = { CASUAL: "casual", EARNED: "earned", DUTY: "duty" };
/** The kinds of fee people ask about by name; "college fees" is all of them. */
const feeKind = /\b(exam|examination|hostel|mess|bus|transport|library|tuition|sports|lab|admission|development|registration|caution|convocation) fees?\b/;
/** Words that turn an ask around. College OS never guesses what to undo, so these always stop a sure choice. */
const turns = new Set(["NOT", "CANCEL", "DELETE", "REJECT"]);
/** What the office corrects in a person's own record, by the words for it. */
const own: Record<string, string> = { mobile: "phone number", phone: "phone number", contact: "phone number", number: "phone number", mail: "email", "e mail": "email", id: "email", sem: "semester", dob: "date of birth" };
const stateChange = /^(ADD|SEND|ENTER|TAKE|APPROVE|UPLOAD|ASSIGN|IMPORT|CHANGE)$/;

const sectionWords = /(?:^|\s)(?:(\d)(?:\s?(?:st|nd|rd|th))?\s?(?:sem|semester)\s)?(?!(?:eee|ece|cse)(?:\s|$)(?![a-f](?:\s|$)))(eee|ece|cse|ise|mech|civil|aiml|ec|ee|cs|cv)[\s-]?([a-f])(?=\s|$)(?:\s(?:section|sec|class))?/;
const roomWords = /(?:^|\s)((?:room|rm|hall|classroom)(?: no| number)? ([a-z]?-?\d{2,4}[a-z]?)|lab(?: no| number)? (\d{1,3}[a-z]?)|([a-z]?\d{3}[a-z]?))(?=\s|$)(?! (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|am|pm|people|students|days|classes))/;

/** Words of College OS that are also words of subject names ("Innovation and Design Thinking"): a subject when the person is on it. */
const lent = new Set(["INNOVATION", "OPPORTUNITY", "RESOURCE", "RESEARCH", "PARTNER", "DECISION", "PRACTICE", "INDICATORS", "BUDGET", "PURCHASE", "DEPARTMENT", "FINANCE", "GRADE", "THING", "SETUP", "AUTOMATION", "AURA", "CASES", "SUPPORT"]);

/** The answers that hold for a day that is over: the record of that day is still there. */
const looksBack = new Set(["answer:requests", "answer:corrections", "answer:day_marks", "answer:day_classes", "answer:changes", "answer:holiday", "answer:next_exam", "answer:notices", "answer:late", "answer:ask_office", "answer:checked", "answer:to_check", "answer:my_leave", "answer:absent_today"]);

/** What each answer can narrow itself to. A part of the question that the answer can't use means the box is not sure of it. */
const takes: Record<string, string> = { "answer:attendance": "subject", "answer:marks": "subject test", "answer:next_exam": "subject day test week month", "answer:seat": "subject day", "answer:next_class": "subject", "answer:day_classes": "subject day time", "answer:changes": "subject day week", "answer:classes_left": "subject",
  "answer:holiday": "day month", "answer:notices": "sender week subject day", "answer:due_work": "subject day week", "answer:teacher": "subject", "answer:can_write": "subject", "answer:pass": "subject", "answer:corrections": "subject", "answer:miss": "subject day time test month week", "answer:absent_today": "day week month time", "answer:checked": "subject day test", "answer:to_check": "subject", "answer:below": "subject", "answer:my_leave": "", "answer:marks_missing": "subject test", "answer:term": "month", "answer:bus": "day", "answer:day_marks": "subject day", "answer:late": "subject day time", "answer:ask_office": "subject day time test week month", "answer:howto": "subject", "answer:sent_work": "subject", "answer:office": "", "answer:hod": "subject" };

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
  // A small word the phrase doesn't list ("where can i see my hall ticket") shapes the sentence; it is half as heavy as what it is about.
  const small = [...said].filter(([m]) => quiet.has(m) && !phrase.split(" ").some(x => x.replace("?", "") === m)).reduce((n, [, w]) => n + w, 0) * 0.5;
  return { score: total ? Math.min(1, (explained + unknown) / (total - small)) : 0, explained };
}

export function understand(text: string, setting: Setting): Understanding {
  const lower = normal(text).slice(0, 300), { role, today } = setting;
  // Class names and rooms first: "eee a" and "lab 3" are places, not words to weigh.
  const section = sectionWords.exec(lower), mark = role === "student" && /\b(?:marks?|scores?|scored|got|get|mila|mile|bantu|aaye|aaya|result|anka|how much)\b/.test(lower) ? markSaid(lower) : undefined, place = mark ? null : roomWords.exec(section ? lower.replace(section[0], " ") : lower);
  const letter = section ? null : /(?:^|\s)(section [a-f])(?=\s|$)/.exec(lower);
  const label = section ? `${section[2]} ${section[3]}` : letter?.[1], room = place ? place[2] ?? place[4] ?? `lab ${place[3]}` : undefined;
  let rest = section ? lower.replace(section[0], " ") : letter ? lower.replace(letter[1], " ") : lower;
  if (place) rest = rest.replace(place[1], place[2] ? "room" : place[3] ? "lab" : " ");
  // "How much in lab 1": the name of a mark, not a room and not work to hand in.
  if (mark) rest = rest.replace(mark.text, " marks ");
  const time = timeSaid(rest), test = testSaid(rest), sender = senderSaid(rest);
  // "First hour" is a class. The times themselves stay for ./dates.ts, which gives a booking its hour.
  if (time.nth) rest = rest.replace(time.text.at(-1)!, " class ");
  const words = read(rest), { said, used } = readDates(words, today, pastTense.test(rest));
  // The subject is looked for in the words that mean nothing else here, and in the few that a subject's name shares with a page's.
  const loose = words.flatMap((x, i) => used.has(i) || x.meaning && !x.slip && !lent.has(x.meaning) && x.meaning !== "LAB" ? [] : [x.word]), subject = subjectSaid(loose, setting.subjects ?? []);
  const isSubject = (x: Read) => subject.words.has(x.word) && (!x.meaning || x.slip || lent.has(x.meaning) && subject.subjects.length > 0);
  const weights = new Map<string, number>(), names: string[] = [];
  let unknown = 0;
  words.forEach((item, i) => {
    if (used.has(i) || item.meaning === "FILLER") return;
    let meaning = item.meaning;
    if (isSubject(item)) meaning = subject.subjects.length || role !== "student" ? "SUBJECT" : null;
    if (!meaning) { if (/^(st|nd|rd|th|day|days|week|weeks|month|months|january|february|march|april|june|july|august|september|october|november|december|\d+)$/.test(item.word)) return; unknown++; weights.set("?", (weights.get("?") ?? 0) + 1); names.push(item.word); return; }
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
      if (!item.when.length) continue;
      const best = item.when.map(phrase => fit(phrase, weights, total, item.free === "asked" ? asked : item.free ?? false)).sort((a, b) => b.score - a.score || b.explained - a.explained)[0];
      if (best.score > 0) found.push({ key: item.key, type, path: item.path, label: item.label, hint: item.hint, score: best.score + lift, explained: best.explained, details: {} });
    }
  };
  const day = said.from, otherDay = day !== null && day !== today || said.unclear, past = day !== null && day < today;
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

  // Frames: the same meanings read as record, question, subject, person, day and time (./frames.ts).
  const has = (...m: string[]) => m.some(x => weights.has(x)), number = /\b(\d{2,3})\b(?! ?(?:st|nd|rd|th|am|pm))/.exec(rest)?.[1];
  const heard: Heard = { role, text: rest, has, all: (...m) => m.every(x => weights.has(x)), subject: subject.subjects.length > 0 || role !== "student" && !!subject.other, other: !!subject.other, strange: unknown > 0, time, sender,
    day: day !== null, past, length: said.days !== null, daysTo: daysSaid(rest), bare: subject.subjects.length > 0 && [...weights.keys()].every(m => m === "SUBJECT" || m === "LAB"), section: !!label, number: number ? Number(number) : null };
  const allowed = new Set<string>(), framed = new Set<string>();
  for (const frame of frames) {
    if (!frame.roles.includes(role) || !frame.when(heard)) continue;
    const uses = new Set(frame.uses.split(" ")), left = frame.uses === "*" ? 0 : [...weights.keys()].filter(m => m !== "?" && !uses.has(m) && !quiet.has(m) && !(m === "NOT" && frame.key.startsWith("answer:"))).reduce((n, m) => n + weight(m) * 0.4, 0);
    // A subject that is not theirs is no doubt about what is asked; lib/ask/index.ts says that they are not on it.
    const strange = frame.names ? 0 : Math.max(0, unknown - (subject.other && role === "student" ? 1 : 0)), key = frame.key === "answer:goal" ? "answer:miss" : frame.key, place = [...pages, ...forms, ...answers].find(p => p.key === key && p.roles.includes(role));
    const value = key.startsWith("answer:");
    const full = (frame.worth ?? 1.1) - left * (value ? 1.5 : 1) - strange * (value ? 0.4 : key.startsWith("do:") ? 0.08 : 0.24), points = value && strange ? Math.min(full, 0.7) : full;  // a word nobody knows may be a name: never a sure value beside it
    if (frame.not) allowed.add(key);
    if (points <= 0.3) continue;
    framed.add(key);
    found.push(key === "answer:miss" ? { key, type: "answer", path: "/academics", label: "Your attendance if you miss class", hint: "Worked out from your own attendance", score: points, explained: 8, details: { ask: number ? `how many classes do i need to reach ${number}% attendance` : "how many classes do i need to attend" } }
      : { key, type: key.startsWith("do:") ? "do" : key.startsWith("page:") ? "page" : "answer", path: place!.path, label: place!.label, hint: place!.hint, score: points, explained: 8, details: {} });
  }

  const how = asksHow.test(rest) ? guideFor(role, rest, m => weights.has(m)) : undefined;
  if (how) {
    const left = how.uses[0] === "*" ? 0 : [...weights.keys()].filter(m => m !== "?" && !how.uses.includes(m) && !quiet.has(m) && !["SUBJECT", "SUBMIT", "SEND", "UPLOAD", "ENTER", "ADD", "JOIN", "PAY", "GRADE", "STUDENT", "COURSE", "TAKE"].includes(m)).length;
    found.push({ key: "answer:howto", type: "answer", path: "/help", label: how.guide.title, hint: "Step by step", score: 1.34 - left * 0.4 - unknown * 0.3, explained: 8, details: { topic: how.guide.id } });
  }

  const detailsFor = (key: string): Details => {
    const d: Details = {}, able = takes[key] ?? "";
    if (subject.subjects.length && (able.includes("subject") || key === "do:correction")) d.subjects = subject.subjects;
    if (able.includes("time")) { if (time.at) d.at = time.at; if (time.after) d.after = time.after; if (time.before) d.before = time.before; if (time.nth) d.nth = time.nth;
      // "After lunch" and "morning" are hours the college does not keep, so the answer names the hour that was used.
      if (!time.text.length && key === "answer:day_classes") { if (/\bafter lunch\b/.test(rest)) d.after = "13:00"; else if (/\bafternoon\b/.test(rest)) d.after = "12:00"; else if (/\bevening\b/.test(rest)) d.after = "16:00"; else if (/\bmorning\b/.test(rest)) d.before = "12:00"; } }
    if (key === "answer:marks" && mark) d.about = [...mark.name];
    if (able.includes("test") && test && key !== "answer:miss") d.test = test;
    if (key === "answer:notices" && sender) d.sender = sender;
    if (key === "answer:fees") { const kind = feeKind.exec(rest)?.[1]; if (kind) d.fee = kind; }
    if (key === "answer:hod") { d.who = weights.has("PRINCIPAL") ? "principal" : weights.has("CLASSTEACHER") ? "classteacher" : "hod"; const of = words.find(x => x.meaning === "DEPARTMENT" && !/^(dep|branch)/.test(x.word)); if (of) d.department = of.word; }
    if (key === "answer:holiday") { const named = words.find(x => x.meaning === "FESTIVAL"); if (named) d.festival = named.word; }
    // An absence is always behind us: "friday" is the last Friday.
    if (key === "do:correction" || key === "answer:day_marks") { const at = day !== null && day > today ? readDates(words, today, true).said.from : day; if (at && at <= today) d.date = at; }
    if (key === "do:leave" || key === "do:letter") {
      if (said.from) d.from = said.from;
      if (said.to) d.to = said.to;
      // "Sick for 3 days": from today, or the days just over when it is told as past. The form shows them before anything is sent.
      if (!said.from && said.days && weights.has("MEDICAL")) { const over = pastTense.test(rest); d.from = plusDays(today, over ? -said.days : 0); d.to = plusDays(today, over ? -1 : said.days - 1); }
      // "Can't come till Friday" and "sick till 5 jan" start today.
      if (said.from && said.from > today && said.to === said.from && /\b(?:till|until|upto|up to)\b/.test(rest) && !/\bfrom\b/.test(rest)) { d.from = today; d.to = said.from; }
      if (said.half) { d.half = true; if (said.from) d.to = said.from; }
      const kind = Object.keys(kinds).find(k => weights.has(k)); if (kind) d.kind = kinds[kind];
    }
    // Nothing can be booked or announced for a day that is over, so that date stays empty.
    if (key === "do:book_room") { if (said.from && !past) d.date = said.from; if (said.time) d.time = said.time; if (said.people) d.people = said.people; if (said.minutes) d.minutes = said.minutes; const what = purpose(lower); if (what) d.purpose = what; }
    if (key === "do:book_room" || key === "do:repair") { if (room) d.room = room; }
    if (key === "do:repair") d.title = title(lower.replace(/^(?:please |pls |plz )?(?:i want to |want to |need to )?(?:report|complain about|complaint about|complaint)(?: that| a| an| the)? /, ""));
    if (key === "answer:sent_work" || key === "answer:checked" || key === "answer:hod" || key === "answer:due_work") d.about = words.filter((x, i) => !x.meaning && !used.has(i) && (key === "answer:hod" || !isSubject(x)) && /\p{L}{2,}/u.test(x.word)).map(x => x.word);
    if (key === "answer:requests") d.about = ["BONAFIDE", "CERTIFICATE", "LEAVE", "PERMISSION", "LETTER"].filter(m => weights.has(m) && (m !== "LETTER" || /\bletters?\b|ಪತ್ರ|\bpatra\b/.test(rest)) || m === "LEAVE" && Object.keys(kinds).some(k => weights.has(k)));
    if (key === "do:request" && weights.has("FEES")) d.title = "fees";
    if (key === "do:details") { d.title = "details"; const m = detailSaid.exec(rest), what = m && (m[1] ?? (m[0].includes("mail") ? "email" : "phone")); d.purpose = `My ${what ? own[what] ?? what : "details"} in the college records ${what ? "needs" : "need"} a correction. It should be: `; }
    if (key === "answer:ask_office") d.topic = ownOffice(rest, role);
    if (key === "do:certificate") { const what = purpose(lower); if (what) d.purpose = what; }
    if (key === "do:notice" || key === "do:take_attendance" || key === "do:assignment" || key === "answer:absent_today") { if (label) d.section = label; }
    if (key === "do:notice" && weights.has("HOLIDAY")) { d.title = "Holiday"; if (said.from && !past) d.date = said.from; }
    if (["page:/timetable", "answer:day_classes", "answer:absent_today", "answer:changes", "answer:holiday", "answer:notices", "answer:due_work", "answer:next_exam", "answer:seat", "answer:miss", "answer:bus"].includes(key) && said.from) d.date = said.from;
    return d;
  };
  const ranked = found.sort((a, b) => b.score - a.score || b.explained - a.explained || a.key.localeCompare(b.key));
  // A day other than today turns "who is absent" and "next class" into a look at that day, which is the timetable's.
  // Only some answers can look back, and "next week" is not today or tomorrow: an answer about another day would read as the answer to what was asked.
  const range = said.to !== null && said.to !== said.from;
  const shown = ranked.filter(c => !(otherDay && (c.key === "answer:absent_today" && !past || c.key === "answer:next_class")) && !(range && c.key === "answer:next_class")
    && !(said.unclear && c.key === "answer:changes") && !(past && c.type === "answer" && !looksBack.has(c.key) && !(c.key === "answer:due_work" && givenSaid(rest))));
  const unique = shown.filter((c, i) => shown.findIndex(o => o.key === c.key) === i);
  const [first, second] = unique;
  const close = second && first.score - second.score < 0.025 && second.explained >= first.explained && first.type !== "answer" && second.path !== first.path;
  // A short word read as a slip of the pen ("mach" for "match") is only ever a suggestion.
  const guess = words.some((x, i) => x.slip && x.word.length < 6 && weight(x.meaning!) === 1 && !used.has(i));
  // "Not" belongs to some readings ("fan not working", "if i do not come"); an order to undo something never does.
  const undoes = turned && !(!weights.has("CANCEL") && !weights.has("DELETE") && first && (allowed.has(first.key) || first.type === "answer" && framed.has(first.key) && !weights.has("REJECT") || first.key === "answer:miss" && first.score > 1));
  // Every part that was said has to be used by the answer; one that is left over ("my fees for physics", "attendance last month") is asked back.
  const able = first ? takes[first.key] ?? "" : "", stretch = periodSaid(words.filter((_, i) => !used.has(i)).map(x => x.word).join(" ")) ?? (/\bweeks?\b/.test(rest) ? "week" : undefined);
  const leftOver = first?.type === "answer" && first.key !== "answer:ask_office" && (room !== undefined || !!subject.other && role === "student" && first.key !== "answer:hod" || time.text.length > 0 && !able.includes("time") || subject.subjects.length > 0 && !able.includes("subject") && !weights.has("TEACHER") || test && !able.includes("test") && !["answer:pass", "answer:can_write", "answer:seat"].includes(first.key)
    || day !== null && day !== today && !able.includes("day") || range && first.key !== "answer:miss" || stretch && !able.includes(stretch.includes("week") ? "week" : "month") || weights.has("OTHERPERSON") || first.key === "answer:changes" && /\b(?:next|last|previous) week\b/.test(rest) || first.key === "answer:next_class" && /\bnext (?:to|after) next\b|\bafter (?:this|that|next|the next)\b/.test(rest) || role === "student" && /\b(?:who|whose|whom|everyone|(?:whole|entire|full|all) (?:the |my )?(?:class|section|students))\b/.test(rest) && ["answer:marks", "answer:attendance", "answer:pass", "answer:miss", "answer:can_write"].includes(first.key));
  const sure = Boolean(first) && !undoes && !leftOver && first.score >= 0.78 && !close && !(guess && first.type !== "answer" && first.score < 1.2) && !words.some((x, i) => x.far && !used.has(i) && !isSubject(x));
  const strange = words.filter((x, i) => !x.meaning && !used.has(i) && !isSubject(x) && /\p{L}{2,}/u.test(x.word) && !/^(?:st|nd|rd|th|days?|weeks?|months?|years?)$/.test(x.word) && !periodSaid(x.word)).map(x => x.word);
  const likely = !sure && first?.type === "answer" && first.key !== "answer:miss" && !undoes && !leftOver && !strange.length && !guess && !words.some((x, i) => x.far && !used.has(i)) && first.score >= 0.6 && (!second || first.score - second.score >= 0.1 || second.path === first.path);
  return { sure, likely, strange, words, names, ...(subject.other && role === "student" ? { otherSubject: subject.other } : {}), choices: unique.filter(c => c.score >= 0.34 && !(undoes && stateChange.test(c.key))).slice(0, 3)
    .map(({ explained: _, ...c }) => { void _; return { ...c, score: Math.round(c.score * 100) / 100, details: { ...detailsFor(c.key), ...c.details } }; }) };
}

/** What it is for: the words after "for", without a date. Only used for forms whose purpose the person would type anyway. */
function purpose(lower: string) {
  // A second question behind it ("and how many days it takes") is no part of the purpose.
  const after = /\bfor (?:a |an |the |my )?(?!\d|today|tomorrow|people)([a-z][a-z ]{2,80})$/.exec(lower.split(/ (?:and |also )?(?:how|when|where|what|which|kitn\w+|kab|by when|yavaga|eshtu)\b/)[0])?.[1]?.replace(/\b(today|tomorrow|please|pls)\b/g, "").trim();
  return after ? after[0].toUpperCase() + after.slice(1) : undefined;
}
const title = (text: string) => { const t = text.replace(/\s+/g, " ").trim().slice(0, 140); return t ? t[0].toUpperCase() + t.slice(1) : undefined; };
