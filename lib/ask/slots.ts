import { distance } from "./words";

// The parts of a question that say which one is meant: the subject, the time of day, which class of the day, which test, who a message is
// from. Pure, like ./understand.ts, which decides what is asked. Every part that was said must be used by the answer that is given, or the
// ask box is not sure: an answer about all subjects is no answer about physics.

const small = new Set(["and", "of", "the", "for", "in", "to", "with", "n", "a"]);
/** Words that many subject names share. They help to choose between two, and never name a subject alone when another word does. */
const shared: Record<string, string> = { introduction: "intro", intro: "intro", basic: "intro", basics: "intro", elements: "intro", fundamentals: "intro", principles: "intro", engineering: "engineering", engg: "engineering", applied: "applied",
  advanced: "advanced", theory: "theory", systems: "systems", system: "systems", technology: "technology", science: "science", stream: "stream", lab: "lab", laboratory: "lab", practical: "lab" };
/** Short names students use that are not simply the start of the word. */
const short: Record<string, string> = { math: "mathematics", maths: "mathematics", mathematic: "mathematics", mathmatics: "mathematics", m1: "mathematics", m2: "mathematics", m3: "mathematics", m4: "mathematics", phy: "physics", chem: "chemistry", che: "chemistry", eng: "english", comm: "communication",
  prog: "programming", bio: "biology", elec: "electrical", mech: "mechanical", stats: "statistics", stat: "statistics", evs: "environmental", env: "environmental", dbms: "database", cn: "networks", os: "operating", sig: "signals", micro: "microcontrollers", ganitha: "mathematics" };
/** Names of subjects taught in most engineering colleges, so that one the person is not on is known to be a subject. */
const usual = new Set(`mathematics physics chemistry english kannada biology electronics electrical mechanical mechanics civil graphics programming python java networks signals control machines circuits circuit analog digital power
  microcontrollers microprocessor microprocessors thermodynamics hydraulics surveying statistics probability calculus algebra constitution environmental database vlsi dsp embedded sensors transformers biotechnology cryptography`.split(/\s+/));
const roman: Record<string, string> = { i: "1", ii: "2", iii: "3", iv: "4", v: "5" };
const parts = (name: string) => name.toLowerCase().replace(/&/g, " and ").split(/[^a-z0-9+#]+/).filter(Boolean).map((w, i) => i ? roman[w] ?? w : w);
const known = new Map<string, { name: string; own: string[]; shared: Set<string>; extra: string[]; letters: Set<string>; number?: string }>();

function shape(name: string) {
  const saved = known.get(name); if (saved) return saved;
  // "Mathematics I for Electrical Stream": what follows "for" says for whom it is taught, not what it is.
  const [front, ...rest] = name.split(/\bfor\b/i), all = parts(front).filter(w => !small.has(w)), own = all.filter(w => !(w in shared) && !/^\d+$/.test(w)), first = (list: string[]) => list.map(w => w[0]).join("");
  const words = all.filter(w => !/^\d+$/.test(w)), noLab = words.filter(w => shared[w] !== "lab");
  const made = { name, own: own.length ? own : words, shared: new Set(all.map(w => shared[w]).filter(Boolean)), extra: parts(rest.join(" ")).filter(w => !small.has(w) && !(w in shared)), number: all.find(w => /^\d$/.test(w)),
    letters: new Set([first(words), first(noLab), first(parts(front).filter(w => !/^\d+$/.test(w))), first(own)].filter(x => x.length > 1)) };
  if (known.size > 2000) known.clear();
  known.set(name, made); return made;
}
const same = (word: string, part: string) => word === part || short[word] === part || short[word] !== undefined && part.startsWith(short[word]) || word.length >= 4 && part.startsWith(word) || word.length >= 4 && word.endsWith("s") && part.startsWith(word.slice(0, -1)) || part.length >= 4 && word.startsWith(part) && word.length - part.length <= 2;
const slip = (word: string, part: string) => word.length >= 5 && word[0] === part[0] && distance(word, part, word.length >= 8 ? 2 : 1) <= (word.length >= 8 ? 2 : 1);

export type SubjectSaid = { /** The person's own subjects that fit best; more than one when the words fit both. */ subjects: string[]; /** The words that said it. */ words: Set<string>;
  /** A subject by name, and none of theirs. */ other?: string };

/** The subjects these words point to. `free` are the words that mean something else to College OS as well ("innovation") and count only with the whole name in view. */
export function subjectSaid(words: readonly string[], subjects: readonly string[]): SubjectSaid {
  const none: SubjectSaid = { subjects: [], words: new Set() }, scored: { name: string; points: number; used: string[] }[] = [];
  for (const name of new Set(subjects)) {
    const s = shape(name), used: string[] = []; let points = 0;
    for (const [i, word] of words.entries()) {
      if (s.own.some(p => same(word, p))) { points += 3; used.push(word); }
      else if (s.letters.has(word) || s.letters.has(word.replace(/n/g, "")) && word.length > 3) { points += 3; used.push(word); }
      else if (word.length === 1 && /[a-z]/.test(word) && word !== "a" && word !== "i" && s.own.includes(word)) { points += 3; used.push(word); }
      else if (s.own.some(p => slip(word, p))) { points += 2.5; used.push(word); }
      else if (shared[word] && s.shared.has(shared[word])) { points += 1; used.push(word); }
      else if (s.extra.some(p => same(word, p))) { points += 0.5; used.push(word); }
      else if (/^[1-5]$/.test(word) && s.number === word && s.own.some(p => same(words[i - 1] ?? "", p))) { points += 1; used.push(word); }
      else if (/^m[1-5]$/.test(word) && s.number && s.number !== word[1]) points -= 3;
    }
    if (points >= 2.5) scored.push({ name, points, used });
  }
  if (scored.length) {
    const most = Math.max(...scored.map(x => x.points)), best = scored.filter(x => x.points === most);
    // Physics and Physics Lab: without the word "lab" the subject itself is meant.
    const plain = best.length > 1 && !words.some(w => shared[w] === "lab") ? best.filter(x => !shape(x.name).shared.has("lab")) : best;
    // "Engineering physics" for Applied Physics: the general word belongs to the name that was said.
    return { subjects: (plain.length ? plain : best).map(x => x.name), words: new Set([...best.flatMap(x => x.used), ...words.filter(w => shared[w])]) };
  }
  const other = words.find(w => usual.has(w) || short[w] !== undefined && usual.has(short[w]) && w.length > 2 || w.length >= 6 && [...usual].some(u => slip(w, u)));
  return other ? { ...none, other, words: new Set([other, ...words.filter(w => shared[w])]) } : none;
}

export type TimeSaid = { at?: string; after?: string; before?: string; /** Which class of the day: "first", "last" or its number. */ nth?: number | "first" | "last"; /** The words for it, taken out before the rest is weighed. */ text: string[] };
const hour = (h: string, m: string | undefined, end: string | undefined) => { const n = Number(h), pm = end === "pm" && n < 12 ? n + 12 : end === "am" && n === 12 ? 0 : !end && n < 8 ? n + 12 : n; return pm < 24 && Number(m ?? 0) < 60 ? `${String(pm).padStart(2, "0")}:${m ?? "00"}` : undefined; };
const ordinals: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4, "5th": 5, "6th": 6, "7th": 7, modalane: 1, mottamodala: 1, pehla: 1, pehli: 1, dusra: 2, dusri: 2, doosra: 2, teesra: 3, teesri: 3, aakhri: 0, koneya: 0, kone: 0, eradane: 2, muurane: 3 };
const clockText = String.raw`(\d{1,2})(?:[:.](\d{2}))?(?:\s?(am|pm))?(?:\s?(?:o ?clock|baje|gante|gantege|ghante))?(?!\s?(?:st|nd|rd|th|days?|weeks?|marks|classes|people|students|minutes|mins|hours|hrs|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|percent)\b)(?!\s?(?:to|till|until|upto)\s)(?![\d/-])`;
const said = { after: new RegExp(String.raw`\b(?:after|from|since|past)\s${clockText}`), before: new RegExp(String.raw`\b(?:before|until|till|upto)\s${clockText}`), at: new RegExp(String.raw`\b(?:at|around|by)\s${clockText}`),
  plain: /\b(\d{1,2})(?:[:.](\d{2}))?\s?(?:(am|pm)|(?:o ?clock|baje|gante|gantege))\b/, nth: /\b(modalane|mottamodala|pehla|pehli|dusra|dusri|doosra|teesra|teesri|aakhri|koneya|kone|eradane|muurane|first|last|second|third|fourth|fifth|sixth|seventh|\d ?(?:st|nd|rd|th))\s(?:hour|period|class|lecture|hr)\b(?! test)/ };

/** The time of day that was said, and which class of the day. `text` is normalised (./words.ts). */
export function timeSaid(text: string): TimeSaid {
  const out: TimeSaid = { text: [] };
  for (const key of ["after", "before", "at"] as const) { const m = said[key].exec(text), value = m && hour(m[1], m[2], m[3]); if (value) { out[key] = value; out.text.push(m[0]); } }
  if (!out.at && !out.after && !out.before) { const m = said.plain.exec(text), value = m && hour(m[1], m[2], m[3]); if (value) { out.at = value; out.text.push(m[0]); } }
  const nth = said.nth.exec(text); if (nth) { const word = nth[1].replace(" ", ""), n = ordinals[word]; out.nth = word === "last" || n === 0 ? "last" : n === 1 ? "first" : n; out.text.push(nth[0]); }
  return out;
}

/** The numbers in a test's own name, as its teacher wrote it: "IA-1" and "First test" are both test 1. */
export const testNumbers = (name: string) => (name.toLowerCase().match(/\d+(?:st|nd|rd|th)?|\p{L}+/gu) ?? []).flatMap(w => /^\d+/.exec(w)?.[0].replace(/^0+(?=\d)/, "") ?? ordinals[w]?.toString() ?? []);
/** "Second IA", "ia 2", "2nd internal", "test 1": the number of the test. */
export function testSaid(text: string) {
  const all = [...text.matchAll(/\b(?:ia|cie|internals?|tests?) ?-? ?(\d)\b/g), ...text.matchAll(/\b(first|second|third|1 ?st|2 ?nd|3 ?rd) (?:ia|cie|internals?|tests?)\b/g)].map(m => String(ordinals[m[1].replace(" ", "")] ?? m[1]));
  return new Set(all).size === 1 ? all[0] : undefined;  // two tests in one question are both of them, so none is left out
}

export type Sender = "principal" | "hod" | "office" | "teacher";
/** Who a message is from: "from principal", "did hod post", "principal message". Never "send this to the principal". */
export function senderSaid(text: string): Sender | undefined {
  const who = "(principal|hod|office|admin|sir|mam|madam|maam|teacher|lecturer|professor|faculty)", m = new RegExp(String.raw`\b(?:from|by)(?: \w+){0,2} ${who}\b`).exec(text) ?? new RegExp(String.raw`\b(?:did|has|have|any|what|kya)(?: \w+){0,2} ${who} (?:\w+ ){0,1}(?:post|send|sent|say|said|tell|told|put|give|gave|message|notice|circular|inform|announce|share|upload)`).exec(text)
    ?? new RegExp(String.raw`^(?:(?:any|new|show|latest) )?${who} (?:message|msg|notice|circular|announcement)`).exec(text);
  if (!m || /\bto (?:the |my |our )?(?:principal|hod|office|admin)\b/.test(text)) return undefined;
  return m[1] === "principal" ? "principal" : m[1] === "hod" ? "hod" : m[1] === "office" || m[1] === "admin" ? "office" : "teacher";
}

/** A stretch of time that no reader here can cut a record by ("this month", "last sem", "december"). A date that was read is taken out first. */
export const periodSaid = (text: string) => /\b(?:week|month|(?:this|last|next|whole) year|weekly|monthly|january|february|march|april|june|july|august|september|october|november|december)\b|\b(?:last|previous|prev) (?:sem|semester|term)\b/.exec(text)?.[0].replace(/^(?:previous|prev) /, "last ");

/** "How many days until", "days left", "kitne din baki": the days to a date are asked, whatever the date is of. */
export const daysSaid = (text: string) => /\b(?:how many|kitne|eshtu) (?:more )?(?:days?|din|dina)\b(?=.*\b(?:left|remaining|until|till?|to|go|before|away|more|baki|baaki|bacha|bache|ide|baad|me|mein|for|after|again)\b)|\b(?:days?|din|dina) (?:left|remaining|to go|until|till|before|baad|baki|baaki|bache|ide)\b/i.test(text);

/** One mark by its name: "lab 1", "quiz 2", "assignment no 3". The kind as mark names write it, and its number. */
export function markSaid(text: string): { text: string; name: [string, string] } | undefined {
  const m = /\b(lab|quiz|assignment|asgmt|assgn|homework|hw|worksheet|experiment|exp|unit|module|seminar|viva|project|record|presentation|tutorial)s? ?(?:no|number)? ?-?(\d{1,2})\b/.exec(text);
  return m ? { text: m[0], name: [{ asgmt: "assignment", assgn: "assignment", hw: "homework", exp: "experiment" }[m[1]] ?? m[1], m[2]] } : undefined;
}

/** How far the day is: which of today's classes are over and how many are left. Never the end of the semester, and never "when does it end". */
export const progressSaid = (text: string) => /\bhow (?:much|many) (?:is |are )?(?:over|left|remaining)\b.*\btoday\b/i.test(text) || /\b(?:over|done|finished|completed|left|remaining|bach[aei]|ba+ki|khatam|ho (?:gayi|gaya|gaye)|gone|so far|till now|still there|more)\b/i.test(text) && /\b(?:class(?:es)?|labs?|lectures?|periods?|hours?|college|day)\b/i.test(text)
  && !/\b(?:when|what time|which time|kab|kitne baje|yavaga|yaavaga|sem|semester|term|attend|need|reach|miss\w*|bunk\w*|skip\w*|absent|assignments?|bus|exams?|leave|marks?)\b/i.test(text);
/** What went on in the classes of a day that is over: "what all happened yesterday", "what was taught". */
export const wentOn = (text: string) => /\bwhat(?: all| things| did)? (?:was |were |is |has been |we |they |sir |mam |madam |teachers? |all )*(?:happened|happen|taught|teach|covered|cover|done|do in class|finished)\b|\b(?:taught|what happened)\b/i.test(text);
/** Asked whether a teacher has looked at handed-in work: "did sir check it", "is my record corrected". An order to show something ("check my assignments") is none. */
export const checkedSaid = (text: string) => /\b(?:checked|corrected|evaluated|valued|graded|marked|given marks|got marks|returned|gave marks|put marks)\b/i.test(text) && /\b(?:did|has|have|is|are|was|were|been|yet|not|still|sir|mam|madam|maam|teacher|any|which|how many|got|kya)\b/i.test(text) || /\b(?:did|has|have|kya)\b.*\b(?:sir|mam|madam|maam|miss|teacher|they|he|she|lecturer)\b.*\b(?:check|correct|evaluate|grade|mark|value)\b/i.test(text) || /\b(?:sir|mam|madam|maam|teacher|lecturer) (?:did )?(?:check|checked|corrected|evaluated|graded)\b/i.test(text);
/** Work that was given on a day, not work that is due on it: "what homework did sir give today". */
export const givenSaid = (text: string) => /\b(?:gave|given|give|gives|assigned|put up|homework|hw)\b/i.test(text) && !/\b(?:due|last date|deadline|submit\w*|pending|left|when|marks?|sent|check\w*)\b/i.test(text);
