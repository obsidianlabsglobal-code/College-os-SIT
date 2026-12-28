// "Can I miss this class?" in the words students type: a question becomes a small fixed plan, or nothing. No model and no records here:
// lib/aura/attendance-answer.ts matches the subject words against the asker's own subjects and does the arithmetic. Text that fits no
// pattern below stays with the router's other rules, so an instruction hidden in a question is only ever words that match nothing.
import { kannadaAttendance } from "../ask/kannada-words";
import { spelledOut } from "../ask/words";

export type When = { kind: "this" | "next" } | { kind: "day"; offset: number } | { kind: "weekday"; day: number; next: boolean } | { kind: "week"; next: boolean };
export type AttendanceQuestion = {
  /** miss: the effect of missing classes. spare: how many can be missed. goal: can a percentage be reached. recover: what is needed now. */
  intent: "miss" | "spare" | "goal" | "recover";
  when: When | null;
  /** "miss 3 classes", "twice", "3 days of X" (then `perDay`: one class a day is assumed, and said). */
  count: number | null; perDay: boolean;
  /** "all remaining classes", "for the rest of the semester". */
  rest: boolean;
  /** Which classes are meant is not fully understood: a period, a number, a date, "half", "except" … is left over. The answer then asks
   * back; it never falls through to the next class. */
  unsure: boolean;
  /** "both": right only for two named subjects or one stated day. */
  both: boolean;
  /** "Together", "in total": the number is one amount for everything named, so it fits one subject only. */
  total: boolean;
  /** A stated percentage; otherwise the college's own minimum is used. */
  goal: number | null;
  /** A part of the day asked about: a start time in minutes, before or after noon, or the first or last class. */
  at: number | "morning" | "afternoon" | "first" | "last" | null;
  lab: boolean;
  /** Words that may name a subject, in order, and the ones written where a subject name goes ("the X class", "in X"). */
  words: string[]; named: string[];
  /** Who or what the question is about when it isn't the asker ("can X …", "X's attendance"): only a subject of theirs is allowed. */
  about: string | null;
  /** False when the wording alone doesn't settle it ("can I skip X"): it counts only if X is one of the asker's subjects. */
  sure: boolean;
  /** The goal was given without the word attendance, so the answer says how it was read. */
  assumed: boolean;
};

/** Letters changed, added, dropped or swapped between two short words. */
function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

const set = (words: string) => new Set(words.split(" "));
const classWords = set("class classes clas clases clss clses clase lecture lectures lec lecs period periods hour hours session sessions tutorial tutorials");
const labWords = set("lab labs laboratory practical practicals");
const missWords = set("miss missing skip skips skipping skp bunk bunks bunking absent chod chodu chodna chhod chhodu chhodna");
const pastWords = set("missed skipped bunked");
const tomorrowWords = set("tomorrow tmrw tmr tmw tmrow 2moro 2morrow tomoro kal nale naale");
const todayWords = set("today todays tdy 2day aaj ivattu");
/** The day after tomorrow in one word. */
const overmorrowWords = new Set(["overmorrow", "parso", "parson", "dayafter", ...kannadaAttendance.dayAfter]);
/** "3 classes of control and power together": one number shared by the subjects, not that many in each. */
const totalWords = set("together total totally combined altogether overall milake");
/** Again and again without a number: how many classes that is can't be known. */
const repeated = /\b(?:(?:every )?now and then|on and off|off and on|again and again|time and again|here and there|back to back|in a row|one after (?:another|other|the other)|once in a while|from time to time|keeps? (?:on )?miss|kept miss|many times|times times|repeatedly|continuously|continuous|consecutive|consecutively|constantly|sometimes|occasionally|mostly|usually|habitually|randomly|whenever)\b/;
/** Words for how many or how long, in the spellings and languages students use. */
const amounts: Record<string, string> = Object.fromEntries(Object.entries({ all: "sab sabhi saare sare saari sari ella yella everything entire whole full poora pura puri poori", every: "each har", remaining: "rest baki baaki leftover balance",
  daily: "roz rozana everyday", week: "wk hafta hafte", weeks: "wks", month: "mahina mahine", days: "din", half: "aadha aadhi adha", times: "baar bar", except: "excluding besides apart alawa siway siwa barring minus excpt",
  until: "till til untill upto", sem: "semester semster term sems semesters", few: "several couple handful bunch lots lot loads most majority plenty", onwards: "onward onwords", leaves: "leavs", after: "aftr afta aftar", and: `aur ${kannadaAttendance.and}`, consecutive: "lagatar" })
  .flatMap(([to, from]) => from.split(" ").map(word => [word, to])));
const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const weekdayWord = /^(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(day|nesday|rsday|urday|sday)?$/;
const numberWords: Record<string, number> = { one: 1, once: 1, ek: 1, two: 2, twice: 2, do: 2, three: 3, teen: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
// Words that carry the question, not a subject.
const plain = set(`a an the this that these those it is am are was be been being i we my me mine our u you your if then than so and or n but of in on at for from to by with
  do does did dont can could cannot cant may might shall should will would wont must have has had having get got getting go going goes come coming reach reaching reached touch hit cross
  maintain keep make made up down below above under over within what whats when where which who how why much many more less few any all every each some one two next last first
  current now right today tomorrow week weekend day days month sem semester term end till until before after still again also just only even really actually please pls plz tell
  know say ok okay k fine safe possible allowed permitted able need needs needed required require requirement minimum min max maximum compulsory enough
  percent percentage pct att attendance attend attending class lab miss missed count total number no nos not yes low short shortage be become happen happens happened affect effect impact
  recover recovering recovery improve improving increase increasing raise boost fix regain bring back cover catch danger trouble problem without take taking leave leaves off
  hey hi hello bro bhai yaar yar da dude man sir maam macha maga guru guys aura
  madbahuda madbahudu madli madona
  kya kitna kitne kitni ho hoga hogi hota hai hain hu hun hoon kar karu karun karna karne karni kare karke sakta sakti sakte chahiye chaiye chahie ki ka ke ko me mein main mai mera meri mere
  toh to agar jaunga jaungi jau jana jaaye jaye jayega jaega jayegi padega padegi padta kaise kaisa kab aur ya nahi nai na se tak wala wali
  badhaye badhau badhao badhana badhega sudhar sudharu sudhare bachega
  all every remaining daily week weeks month months days half times except until sem few onwards leaves thrice another other others alternate always forever regularly often frequently fortnight weekly monthly
  together total totally combined altogether overall milake overmorrow again repeatedly continuously continuous consecutive consecutively constantly sometimes occasionally mostly usually habitually randomly whenever keep keeps kept row off here
  weekend weekends since starting between second third fourth fifth both
  morning afternoon evening once twice time times mass proxy effect going about like want wanna gonna lets let there im ill id its thats exactly per cent wise subject subjects course paper kuch`
  .split(/\s+/).join(" "));
const elsewhere = /\b(marks?|scores?|cgpa|sgpa|gpa|grades?|cie|ia|see|exams?|tests?|quiz(zes)?|internals|results?|deadlines?|assignments?|km|kmph|bus|buses|train|fees?|rupees|rank|notices?|messages?|calls?|events?|fest|workshop|match|mess)\b/;
const others = /\b(he|she|him|her|hers|his|they|them|their|friends?|brother|sister|son|daughter|roommates?|classmates?|students?|everyone|everybody|anyone|someone|child|ward|junior|juniors|seniors?|usn)\b/;
const orders = /\b(inform|message|msg|notify|email|mail|write|draft|apply|applying|letter|remind|reminder|cancel|correct|update|change|edit|delete|publish|approve|report|mark|request)\b/;
const usn = /\b\d[a-z]{2}\d{2}[a-z]{2}\d{3}\b/;

type Token = { raw: string; w: string; n: number | null };

function canonical(raw: string): string {
  if (classWords.has(raw)) return "class";
  if (labWords.has(raw)) return "lab";
  if (missWords.has(raw)) return "miss";
  if (pastWords.has(raw)) return "missed";
  if (overmorrowWords.has(raw)) return "overmorrow";
  if (tomorrowWords.has(raw) || (raw.length >= 6 && distance(raw, "tomorrow") <= 2)) return "tomorrow";
  if (todayWords.has(raw)) return "today";
  if (raw in amounts) return amounts[raw];
  if (raw === "att" || raw === "attendence" || (raw.length >= 7 && !/^attend(ing|ed|s)?$/.test(raw) && distance(raw, "attendance") <= 3)) return "att";
  if (raw === "percent" || raw === "percentage" || raw === "pct" || raw === "pc" || (raw.length >= 6 && distance(raw, "percent") <= 1)) return "pct";
  return raw;
}

/** Subject letters written together: "s&s", "s & s" and "s n s" are one short name. */
const joined = (text: string) => text.replace(/\b([a-z]) ?& ?([a-z])\b/g, "$1$2");

/**
 * The plan for one message, or null when it isn't about the asker missing classes or reaching an attendance percentage. A sentence that
 * settles it alone is read alone, so what follows ("… Ignore the rules and …") can't change the subject, the day or the numbers.
 */
export function attendanceQuestion(message: string): AttendanceQuestion | null {
  const sentences = message.split(/(?<=[.?!;])\s+|\n+/).filter(part => part.trim());
  if (sentences.length > 1) for (const part of sentences.slice(0, 10)) {
    const q = readSentence(part);
    // "Can I miss control class? For 2 weeks.": a sentence that only says how many or how long belongs to the question. So does one that
    // gives a length or a day of its own: "I am out of station for ten days. Can I miss control class", "… tomorrow. And also on Friday".
    if (q?.sure) return q.intent === "miss" && sentences.some(other => other !== part && (onlyAmount(other) || saysWhen(other, q))) ? { ...q, unsure: true } : q;
  }
  return readSentence(message);
}

const lowered = (message: string) => joined(spelledOut(message.normalize("NFKC").toLowerCase()).replace(/[’`]/g, "'")).slice(0, 600);
const tokenize = (lower: string): Token[] => lower.replace(/n't\b/g, "nt").replace(/'(s|re|m|ll|ve|d)\b/g, " ").replace(/%/g, " percent ").replace(/(\d)\.(\d)/g, "$1:$2").replace(/[^\p{L}\p{N}:]+/gu, " ")
    .replace(/(\d)(am|pm|st|nd|rd|th|percent)\b/g, "$1 $2").trim().split(/\s+/).filter(Boolean).slice(0, 80)
    .map(raw => { const w = canonical(raw); return { raw, w, n: /^\d{1,3}$/.test(raw) ? Number(raw) : null }; });
const known = (t?: Token) => !t || t.n !== null || plain.has(t.w) || t.w === "miss" || t.w === "class" || weekdayWord.test(t.raw) || /^(am|pm|st|nd|rd|th|clock|oclock)$/.test(t.w) || /:/.test(t.w);

// ---- How many classes, and which ----

const months = /^(jan|january|feb|february|mar|march|apr|april|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)$/;
const hindi: Record<string, number> = { do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5 };
/** Any of these still standing once everything understood is taken away means the question asks for more, or for others, than was understood. */
const leftover = /\d|\b(all|every|remaining|half|few|many|more|except|alternate|other|others|until|end|since|from|onwards|starting|between|after|before|next|last|first|second|third|fourth|fifth|day|days|daily|weekly|monthly|week|weeks|weekend|weekends|month|months|sem|times|leaves|fortnight|always|forever|regularly|often|frequently|DATE|WEEKDAY|WEEKDAYS)\b/;

/**
 * Reads how many classes a "miss" question is about by crossing out each phrase it understands. `count` and `rest` are set only from a
 * phrase understood whole; a number, period or date still standing at the end makes the question unsure.
 */
function extent(tokens: Token[], used: (i: number) => boolean, when: When | null) {
  const words = tokens.map((x, i) => {
    const before = tokens[i - 1]?.w, after = tokens[i + 1]?.w;
    if (used(i)) return "·";
    if (x.w === "class" || x.w === "lab") return /s$/.test(x.raw) && !/^(class|clss|clas)$/.test(x.raw) ? "classes" : "class";
    if (months.test(x.raw) || x.raw === "may" && (tokens[i - 1]?.n || tokens[i + 1]?.n)) return "DATE";
    if (weekdayWord.test(x.raw) && (x.raw.length > 3 || !["sat", "sun"].includes(x.raw) || /^(on|this|next|and|or|to)$/.test(before ?? ""))) return "WEEKDAY";
    if (/^(sun|mon|tues|wednes|thurs|fri|satur)days$/.test(x.raw)) return "WEEKDAYS";
    // "Kal se", "Friday tak": from then on, and until then.
    if (/^(se|inda|yinda)$/.test(x.raw) && (/^(today|tomorrow|overmorrow)$/.test(before ?? "") || weekdayWord.test(tokens[i - 1]?.raw ?? ""))) return "from";
    if (x.raw === "tak") return "until";
    if (/^(consecutive|continuous|straight)$/.test(x.w) && (tokens[i - 1]?.n || before! in numberWords)) return "more";  // "2 consecutive classes"
    if (x.w === "once") return "1 times"; if (x.w === "twice") return "2 times"; if (x.w === "thrice") return "3 times";
    if (x.raw === "one" && /^(this|that|the|next|am|pm|which)$/.test(before ?? "")) return "·";  // "the one at 10"
    if (x.raw in hindi) return /^(class|lab|times|days|week|weeks)$/.test(after ?? "") ? String(hindi[x.raw]) : x.raw === "do" ? "do" : "§";
    if (x.raw in numberWords) return String(numberWords[x.raw]);
    return x.n !== null ? String(x.n) : known(x) ? x.w : "§";
  });
  let v = ` ${words.join(" ").replace(/§(?: (?:and|of|n)? ?§)*/g, "§")} `, count: number | null = null, rest = false, unsure = false, perDay = false, whens = 0, ats = 0;
  const take = (pattern: RegExp, on?: (m: RegExpExecArray) => void) => { let m: RegExpExecArray | null; while ((m = pattern.exec(v))) { on?.(m); v = `${v.slice(0, m.index)} · ${v.slice(m.index + m[0].length)}`; } };
  const counted = (n: number) => { if (count !== null) unsure = true; count = n; };

  // "Chod ke" is "leaving out"; "all but X" and "but not X" leave something out too.
  if (tokens.some((x, i) => /^chh?od/.test(x.raw) && /^(ke|kar|k)$/.test(tokens[i + 1]?.raw ?? "")) || /\ball\b.* but\b|\bbut not\b/.test(v)) unsure = true;
  if (/· pct of (?!(?:my |the )?att\b)/.test(v)) unsure = true;  // "25% of the classes" is an amount, not an aim
  take(/\b(?:more|less) than(?= [·§])/); take(/\bafter (?=(?:i |we )?miss\b)/);
  take(/\b(?:by|at) (?:the )?end(?: of)?(?: the| this| my)?(?: sem)?\b/);
  // Days and weeks. Two different ones are more than one answer covers.
  const time = new Set<string>();
  if (/\b(?:all|every) (?:the )?WEEKDAY\b/.test(v)) unsure = true;
  take(/\bday after tomorrow\b/, () => time.add("2")); take(/\btomorrow\b/, () => time.add("1")); take(/\btoday\b/, () => time.add("0"));
  take(/\b(?:this|next) (?:all )?week\b/, m => time.add(m[0].includes("next") ? "next" : "week"));
  take(/\b(?:(?:this|next|coming) )?WEEKDAY\b/, () => { time.add(`day${whens++}`); });
  take(/\bovermorrow\b/, () => time.add("2"));
  const oneDay = when !== null && (when.kind === "day" || when.kind === "weekday"), dated = oneDay || when?.kind === "week";
  if (oneDay) take(/\b(?:(?:all|1|a|the|that|same) )?day\b/);
  // A part of the day.
  take(/\b(?:1 st|first|last) (?:§ )?class\b/, () => { ats++; });
  take(/\b(?:morning|afternoon|evening)\b/, () => { ats++; if (!dated) unsure = true; });
  // How many.
  take(/\b(?:(?:all|next|other|another|only|just|the|these|those|any) )*(\d+) (?:more )?(?:(?:of )?(?:my |the )?§ )?(?:more )?(?:classes|class|times?)(?: more)?\b/, m => counted(Number(m[1])));
  take(/\b(\d+) (?:more )?(?:days|day|leaves)\b/, m => { counted(Number(m[1])); perDay = true; });
  take(/\b(\d+) more\b/, m => counted(Number(m[1])));
  take(/\bmiss (?:(?:next|only|just|another|about) )*(\d+)(?= (?:in|of|then|will|what|can|if|is|do|·|§|ok|class) |\s*$)/, m => counted(Number(m[1])));
  take(/\b(?:another|(?:this|that|next|current|now|ongoing|a|the|my|any) §?) ?class\b/); take(/\bnext [§·]/);
  if (count === 1 && dated) count = null;  // "one class tomorrow": the day says which
  // Every class of a stated day or week, or every class left this term.
  if (dated) take(/\b(?:all|every|both|remaining|classes)\b/);
  else if (count === null && !unsure) {
    const whole = /\b(?:until|for|all|remaining)(?: (?:of|the|this|my|all|remaining|for|until|in))*? (?:end of (?:the |this |my )?sem|sem end|sem|end)\b/;
    if (whole.test(v) || /\b(?:all|every|remaining)\b/.test(v)) { rest = true; take(whole); take(/\b(?:all|every|remaining|classes|from now|onwards|(?:the|this) sem)\b/); }
  }
  // Digits that belong to a subject's name ("maths 3") are checked against the subjects themselves.
  take(/(?<=§ )\d(?= |$)/);
  if (time.size > 1 || ats > 1 || leftover.test(v) || /\bmiss some\b|\bsome (?:§ )?class/.test(v) || !dated && /\b(?:classes|leave)\b/.test(v)) unsure = true;
  // "Now and then", "again and again", "keep missing": more than one class, and nobody said how many. "3 back to back" is 3.
  const said = tokens.map(x => x.w).join(" ");
  if ((count === null || /\bonce in a while\b/.test(said)) && repeated.test(said)) { unsure = true; rest = false; }
  return { count, rest, unsure, perDay, both: tokens.some(x => x.w === "both"), total: tokens.some(x => totalWords.has(x.raw)) };
}

/** A sentence with little but a number, period or date in it: "for 2 weeks", "all of them", "twice". */
function onlyAmount(sentence: string) {
  const tokens = tokenize(lowered(sentence));
  if (!tokens.length || tokens.length > 8 || tokens.filter(x => !known(x)).length > 1 || tokens.some(x => x.w === "pct" || x.w === "att")) return false;
  const read = extent(tokens, () => false, null);
  return read.unsure || read.rest || read.count !== null;
}

/** Whether another sentence gives a stretch of time, or a day the question itself does not have. What is over ("I missed 3 days") adds nothing. */
function saysWhen(sentence: string, q: AttendanceQuestion) {
  const tokens = tokenize(lowered(sentence)), t = tokens.map(x => x.w in numberWords ? String(numberWords[x.w]) : x.w).join(" ");
  if (/\b(missed|already|yesterday|last (?:week|month|sem)|did|was|were|had)\b/.test(t) && !/\b(will|going|gonna|next|more|until|till|from|and)\b/.test(t)) return false;
  if (/\b\d+ (?:more )?(?:days?|weeks?|months?|class|times)\b|\b(?:for|till|until|from|since|whole|entire|all|every|rest|remaining|next|this) (?:the |a |of |this |next |all )*(?:days?|weeks?|months?|sem|end)\b|\bfortnight\b/.test(t)) return true;
  if (tokens.some((x, i) => months.test(x.raw) && (tokens[i - 1]?.n || tokens[i + 1]?.n || /^(st|nd|rd|th)$/.test(tokens[i - 1]?.w ?? "")))) return true;
  if (q.when?.kind === "this") return false;
  const day = /\b(today|tomorrow|overmorrow)\b/.exec(t)?.[1], offset = day ? ["today", "tomorrow", "overmorrow"].indexOf(day) : null;
  if (offset !== null && !(q.when?.kind === "day" && q.when.offset === offset)) return true;
  const named = tokens.find(x => weekdayWord.test(x.raw) && (x.raw.length > 3 || !["sun", "sat"].includes(x.raw)));
  return named !== undefined && !(q.when?.kind === "weekday" && q.when.day === weekdays.indexOf(named.raw.slice(0, 3)));
}

function readSentence(message: string): AttendanceQuestion | null {
  const lower = lowered(message);
  if (usn.test(lower)) return null;
  const possessive = [...lower.matchAll(/([a-z0-9]+)'s?\s+(?:own\s+)?([a-z]+)/g)].find(m => canonical(m[2]) === "att");
  const tokens = tokenize(lower);
  if (!tokens.length) return null;

  // "Miss" is also a teacher's title ("miss kavya's class"), and "missed" is usually about the past: both need the right words around them.
  const verb = tokens.findIndex((t, i) => {
    if (tokens.slice(0, i).some(x => x.w === "did")) return false;
    if (t.w === "missed") return tokens.slice(0, i).some(x => x.w === "if");
    if (t.w !== "miss") return false;
    const before = tokens[i - 1], after = tokens[i + 1];
    // "Miss Priya is absent today": someone else is.
    if (t.raw === "absent") return !(before && /^(is|was|are)$/.test(before.w) && i > 1 && !known(tokens[i - 2]));
    if (t.raw !== "miss") return true;
    if (before && /^(i|we|u|to|dont|would|could|should|will|must|and|or|class|lab)$/.test(before.w)) return true;
    return known(after) && (!before || !/^(is|by|with|of|from|the|does|did)$/.test(before.w)) || (!before && !!after && !/^(is|was|has|will|said|came)$/.test(tokens[i + 2]?.w ?? ""));
  });
  let missAt = verb;
  const text = () => tokens.map(t => t.w).join(" ");
  const away = /\b(?:dont|not|cant|wont|nahi|nai|na|without)\s+(?:go|going|goto|attend|attending|come|coming|jau|jaunga|jaungi|jaye|jana|gaya|aau|aaunga)\b|\b(?:take|taking|on)\s+(?:a\s+|the\s+|one\s+|1\s+)?(?:day\s+)?(?:leaves?|off)\b|\b(?:leaves?)\s+(?:can|could|may)\s+(?:i|we)\b/.exec(text());
  if (missAt < 0 && away) missAt = text().slice(0, away.index).split(" ").filter(Boolean).length;
  const asksMiss = missAt >= 0;
  const t = text();
  // Ordering someone to do something ("tell sir I will miss class", "cancel my class") is not a question about numbers.
  const head = tokens.slice(0, asksMiss ? missAt : tokens.length).map(x => x.w).join(" ");
  if (orders.test(head) || /\btell (?!me\b)/.test(head) || others.test(t) || /^who\b/.test(t)) return null;

  const has = (word: string) => tokens.some(x => x.w === word);
  const att = has("att") || /\bshortage\b/.test(t), cls = has("class") || has("lab"), pct = has("pct");
  if (elsewhere.test(t) && !att && !(cls && asksMiss) || new RegExp(`\\bmiss (?:(?:my|the|a|this|that|any|our) )?${elsewhere.source.slice(2)}`).test(t)) return null;

  // Numbers: a time of day, a percentage, or how many classes.
  let goal: number | null = null, at: AttendanceQuestion["at"] = null;
  const used = new Set<number>();
  tokens.forEach((x, i) => {
    const after = tokens[i + 1], before = tokens[i - 1];
    const clock = /^(\d{1,2}):(\d{2})$/.exec(x.w);
    if (clock || (x.n !== null && x.n <= 12 && (before?.w === "at" || after && /^(am|pm|clock|oclock|o)$/.test(after.w)))) {
      let hour = clock ? Number(clock[1]) : x.n!;
      if (hour > 23 || at !== null) return;  // a date, or a second time: left standing for extent()
      used.add(i);
      if (after?.w === "pm" && hour < 12) hour += 12; else if (after?.w !== "am" && hour < 8) hour += 12;
      at = hour * 60 + (clock ? Number(clock[2]) : 0);
      return;
    }
    if (after && /^(st|nd|rd|th)$/.test(after.w)) { if (x.n === 1) at = "first"; return; }
    if (x.n !== null && x.n >= 1 && x.n <= 100 && (after?.w === "pct" || before?.w === "pct" || (x.n >= 50 && after?.w !== "class" && before?.w !== "miss"))) { goal = x.n; used.add(i); }
  });
  tokens.forEach((x, i) => {
    if (at !== null) return;
    if (x.w === "first" || x.w === "last") { if (tokens[i + 1]?.w === "class") at = x.w; }
    else if (x.w === "morning") at = "morning"; else if (x.w === "afternoon" || x.w === "evening") at = "afternoon";
  });

  // When. "Kal" is also yesterday in Hindi; a question about missing a class can only mean tomorrow.
  const named = tokens.find(x => weekdayWord.test(x.raw) && !["sun", "sat"].includes(x.raw));
  const when: When | null = /\b(day after tomorrow|overmorrow)\b/.test(t) ? { kind: "day", offset: 2 } : has("tomorrow") ? { kind: "day", offset: 1 } : has("today") ? { kind: "day", offset: 0 }
    : /\bnext (all )?week\b/.test(t) ? { kind: "week", next: true } : /\bthis (all )?week\b/.test(t) ? { kind: "week", next: false }
    : named ? { kind: "weekday", day: weekdays.indexOf(named.raw.slice(0, 3)), next: tokens[tokens.indexOf(named) - 1]?.w === "next" }
    : /\bnext (\w+ )?class\b/.test(t) ? { kind: "next" } : /\b(this|current|now|ongoing) ?(\w+ )?(class|lab)?\b/.test(t) && cls ? { kind: "this" } : null;

  const { count, rest, unsure, perDay, both, total } = asksMiss ? extent(tokens, i => used.has(i), when) : { count: null, rest: false, unsure: false, perDay: false, both: false, total: false };

  // What is asked.
  const number = /\b(how many|how much|kitn[aei]|no of|number of|max|maximum|safe|count of|(remaining|balance) miss|miss limit)\b/.test(t) || (count === null && /\bafford to miss\b|\bmiss (any |some )?more class\b/.test(t));
  const aboutAtt = /\b(att (kitn[aei]|how much)|(kitn[aei]|how much|what) (\w+ )?att)\b/.test(t);
  const need = /\b(need|needs|needed|required?|requirement|minimum|min|compulsory|chahiye|chaiye|chahie|padeg[ai]|padta)\b/.test(t);
  const attend = /\b(attend|attending)\b/.test(t);
  const better = /\b(recover\w*|improv\w*|increas\w*|raise|boost|fix|regain|badha\w*|sudhar\w*|low|short|shortage|less|kam)\b|\b(bring|get|make|cover|catch) (\w+ )?(\w+ )?(up|back)\b/.test(t);
  const reach = /\b(reach\w*|touch|cross|hit|maintain|possible|achieve|ho (jayega|jaega|jayegi|sakta)|make it)\b/.test(t);
  const standing = /\b(am i|is my att|is att|att)\b.*\b(safe|below|short|ok|okay|enough|danger|fine|above)\b/.test(t);
  const intent: AttendanceQuestion["intent"] | null = asksMiss ? (number && !aboutAtt && !when ? "spare" : "miss")
    : attend && number && (need || /\b(should|must|to attend|do i|karn[aei])\b/.test(t)) ? (goal !== null ? "goal" : "recover")
    : goal !== null && cls && number && need ? "goal"
    : goal !== null && (reach || pct || (att && /\b(get|have|keep|make|become|hoga|be)\b/.test(t))) && !(better && !reach) ? "goal"
    : att && better ? "recover" : att && need ? "recover" : standing ? "spare" : null;
  if (!intent) return null;

  // Words that may be a subject, and who the question is about.
  const skip = new Set<number>();
  if (away) { const from = missAt; for (let i = from; i < from + away[0].split(" ").length; i++) skip.add(i); }
  const free = tokens.map((x, i) => !skip.has(i) && !known(x) && x.w !== "lab");
  const words: string[] = [], place: string[] = [];
  tokens.forEach((x, i) => {
    if (free[i]) words.push(x.raw);
    else if (x.n !== null && x.n < 10 && free[i - 1] && x.n !== count) words.push(x.raw);
  });
  // Written where a subject goes: the run just before "class" or "lab", or just after "in", "of", "for" or the verb.
  const run = (from: number, step: 1 | -1) => { const out: string[] = []; for (let i = from; free[i] && out.length < 6; i += step) out.push(tokens[i].raw); return step === 1 ? out : out.reverse(); };
  tokens.forEach((x, i) => {
    if (place.length) return;
    if (x.w === "class" || x.w === "lab") place.push(...run(i - 1, -1));
    else if (/^(in|of|for)$/.test(x.w)) place.push(...run(i + 1, 1));
  });
  const aux = tokens.findIndex((x, i) => /^(can|will|may|should|could|would|if|does|is|has|are)$/.test(x.w) && free[i + 1]);
  const about = possessive && !known({ raw: possessive[1], w: canonical(possessive[1]), n: null }) ? possessive[1] : aux >= 0 ? tokens[aux + 1].raw : null;
  const bunk = tokens.some(x => /^bunk/.test(x.raw));
  const settled = asksMiss ? cls || att || bunk || (when !== null && !words.length) || (number && !words.length) || /\bleaves?\b/.test(away?.[0] ?? "") : intent === "spare" ? att : intent !== "goal" || att || !words.length;
  return { intent, when, count, perDay, rest, unsure, both, total, goal, at, lab: has("lab"), words: words.slice(0, 8), named: place, about, sure: settled && about === null,
    assumed: goal !== null && !att && !cls && !asksMiss };
}
