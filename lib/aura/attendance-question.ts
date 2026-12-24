// "Can I miss this class?" in the words students type: a question becomes a small fixed plan, or nothing. No model and no records here:
// lib/aura/attendance-answer.ts matches the subject words against the asker's own subjects and does the arithmetic. Text that fits no
// pattern below stays with the router's other rules, so an instruction hidden in a question is only ever words that match nothing.

export type When = { kind: "this" | "next" } | { kind: "day"; offset: number } | { kind: "weekday"; day: number } | { kind: "week"; next: boolean };
export type AttendanceQuestion = {
  /** miss: the effect of missing classes. spare: how many can be missed. goal: can a percentage be reached. recover: what is needed now. */
  intent: "miss" | "spare" | "goal" | "recover";
  when: When | null;
  /** "miss 3 classes". */
  count: number | null;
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
  if (tomorrowWords.has(raw) || (raw.length >= 6 && distance(raw, "tomorrow") <= 2)) return "tomorrow";
  if (todayWords.has(raw)) return "today";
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
  if (sentences.length > 1) for (const part of sentences.slice(0, 10)) { const q = readSentence(part); if (q?.sure) return q; }
  return readSentence(message);
}

function readSentence(message: string): AttendanceQuestion | null {
  const lower = joined(message.normalize("NFKC").toLowerCase().replace(/[’`]/g, "'")).slice(0, 600);
  if (usn.test(lower)) return null;
  const possessive = [...lower.matchAll(/([a-z0-9]+)'s?\s+(?:own\s+)?([a-z]+)/g)].find(m => canonical(m[2]) === "att");
  const tokens: Token[] = lower.replace(/n't\b/g, "nt").replace(/'(s|re|m|ll|ve|d)\b/g, " ").replace(/%/g, " percent ").replace(/(\d)\.(\d)/g, "$1:$2").replace(/[^\p{L}\p{N}:]+/gu, " ")
    .replace(/(\d)(am|pm|st|nd|rd|th|percent)\b/g, "$1 $2").trim().split(/\s+/).filter(Boolean).slice(0, 80)
    .map(raw => { const w = canonical(raw); return { raw, w, n: /^\d{1,3}$/.test(raw) ? Number(raw) : null }; });
  if (!tokens.length) return null;
  const known = (t?: Token) => !t || t.n !== null || plain.has(t.w) || t.w === "miss" || t.w === "class" || weekdayWord.test(t.raw) || /^(am|pm|st|nd|rd|th|clock|oclock)$/.test(t.w) || /:/.test(t.w);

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
  let goal: number | null = null, count: number | null = null, at: AttendanceQuestion["at"] = null;
  tokens.forEach((x, i) => {
    const after = tokens[i + 1], before = tokens[i - 1];
    const clock = /^(\d{1,2}):(\d{2})$/.exec(x.w);
    if (clock || (x.n !== null && x.n <= 12 && after && /^(am|pm|clock|oclock|o)$/.test(after.w))) {
      let hour = clock ? Number(clock[1]) : x.n!;
      if (after?.w === "pm" && hour < 12) hour += 12; else if (after?.w !== "am" && hour < 8) hour += 12;
      at = hour * 60 + (clock ? Number(clock[2]) : 0);
      return;
    }
    if (after && /^(st|nd|rd|th)$/.test(after.w)) { if (x.n === 1) at = "first"; return; }
    if (x.n !== null && x.n >= 1 && x.n <= 100 && (after?.w === "pct" || before?.w === "pct" || (x.n >= 50 && after?.w !== "class"))) { goal = x.n; return; }
    const n = x.n ?? (x.raw in numberWords && !(x.raw === "do" || x.raw === "teen") ? numberWords[x.raw] : null);
    if (n && n <= 60 && asksMiss && i > 0 && (after?.w === "class" || i - missAt <= 3 && i > missAt && known(before))) count = n;
  });
  tokens.forEach((x, i) => {
    if (at !== null) return;
    if (x.w === "first" || x.w === "last") { if (tokens[i + 1]?.w === "class") at = x.w; }
    else if (x.w === "morning") at = "morning"; else if (x.w === "afternoon" || x.w === "evening") at = "afternoon";
  });

  // When. "Kal" is also yesterday in Hindi; a question about missing a class can only mean tomorrow.
  const named = tokens.find(x => weekdayWord.test(x.raw) && !["sun", "sat"].includes(x.raw));
  const when: When | null = /\b(day after tomorrow|parso|overmorrow)\b/.test(t) ? { kind: "day", offset: 2 } : has("tomorrow") ? { kind: "day", offset: 1 } : has("today") ? { kind: "day", offset: 0 }
    : /\bnext week\b/.test(t) ? { kind: "week", next: true } : /\b(this|whole|full|entire) (week)\b/.test(t) ? { kind: "week", next: false }
    : named ? { kind: "weekday", day: weekdays.indexOf(named.raw.slice(0, 3)) }
    : /\bnext (\w+ )?class\b/.test(t) ? { kind: "next" } : /\b(this|current|now|ongoing) ?(\w+ )?(class|lab)?\b/.test(t) && cls ? { kind: "this" } : null;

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
  return { intent, when, count, goal, at, lab: has("lab"), words: words.slice(0, 8), named: place, about, sure: settled && about === null,
    assumed: goal !== null && !att && !cls && !asksMiss };
}
