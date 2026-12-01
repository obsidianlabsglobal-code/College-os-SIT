// Personal data guard for AI prompts that leave NEXUS (Gemini free tier, whose prompts Google may use to improve its
// products). Pure: it is given the prompt and the college's own member names and returns either a safe prompt or a plain
// refusal. The Gemini port calls it on every request before anything is sent, so no caller can skip it.
//
// What it removes:
//   - names of the college's members (full names, and a member's first or last name written with a capital letter),
//     replaced by "Person A", "Person B" ... so the passage still reads; the names are put back in the answer locally
//   - USNs and labelled roll, register or admission numbers -> "(ID removed)"
//   - email addresses -> "(email removed)", phone numbers and long digit runs -> "(number removed)"
//   - any sentence that ties a person to marks, grades, results, percentages or attendance -> "(Personal marks removed.)"
//   - any sentence that ties a person to health or medical words -> "(Personal health detail removed.)"
// A sentence is tied to a person when it names one (after the steps above, a "Person X" or "(ID removed)" marker) or, in a
// text that names someone, uses he, she, his, her or him.
// What it refuses: a request whose own task names a person and is about marks, results or health (it cannot be made safe
// by removing words), a material id that carries personal data (ids are needed for citations), and a request with nothing
// left to send. Names that are not in the member list (for example a visitor) are not recognised.

export type GuardMaterial = { id: string; title: string; text: string };
export type GuardInput = { instruction: string; materials: GuardMaterial[] };
export type GuardCounts = { names: number; ids: number; emails: number; phones: number; marks: number; health: number };
export type GuardResult =
  | { ok: true; instruction: string; materials: GuardMaterial[]; removed: GuardCounts; people: Map<string, string> }
  | { ok: false; reason: string; kind: "personal_task" | "personal_id" | "nothing_left" };

export const guardRefusals = {
  personal_task: "This request is about one person's marks, results or health, so it was not sent to the free AI model.",
  personal_id: "This request carries personal details that cannot be removed, so it was not sent to the free AI model.",
  nothing_left: "Nothing was left to send once personal details were removed, so the free AI model was not asked.",
} as const;

// Common words that are also given names; a capitalised one alone is not taken for a member's name.
const commonWords = new Set(["will", "may", "june", "april", "august", "grace", "joy", "hope", "faith", "rose", "lily", "mark", "bill", "art",
  "sky", "summer", "dawn", "star", "sunny", "rich", "king", "young", "white", "black", "brown", "green", "gray", "grey", "long", "little",
  "page", "hall", "wood", "stone", "field", "park", "dean", "major", "case", "class", "head", "office", "college", "student", "teacher",
  "the", "and", "for", "new", "last", "first", "lab", "team", "club", "day", "week", "term", "unit", "note", "pilot", "demo", "north",
  "south", "east", "west", "said", "gold", "silver", "sun", "moon", "lead", "can", "jay", "ray", "max", "sage", "amber", "ivy", "iris"]);

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const letter = "\\p{L}\\p{N}";

const usn = /(?<![\p{L}\p{N}])[1-4][A-Za-z]{2}\d{2}[A-Za-z]{2,3}\d{3}(?![\p{L}\p{N}])/gu;
const labelledId = /\b(?:roll|reg(?:istration)?|register|admission|enrol(?:l)?ment|student|employee|staff|aadhaa?r|passport)\s*(?:no\.?|number|num\.?|#|id)\s*(?:is|:|-|=)?\s*[A-Za-z0-9][A-Za-z0-9/-]{1,24}/gi;
const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const phones = [
  /(?<![\d])(?:\+|00)\d{1,3}[\s.-]?(?:\(?\d{1,5}\)?[\s.-]?){1,4}\d{2,5}(?![\d])/g,   // +91 98450 12345, +1 (555) 010-0199
  /(?<![\d-])0?[6-9]\d{4}[\s-]?\d{5}(?![\d-])/g,                                         // 98450 12345, 09845012345
  /(?<![\d-])0\d{2,4}[\s-]\d{6,8}(?![\d-])/g,                                            // 0821-2345678
  /\d{10,}/g,                                                                            // any long run of digits
];
const markWords = /\b(?:marks?|scored?|scoring|scores|grades?|graded|gpa|cgpa|sgpa|percent(?:age)?|per cent|results?|failed|fails?|passed|backlogs?|detained|attendance|ranks?|ranked|internals?|cie|re-?exam|supplementary|shortage)\b|%|\b\d{1,3}(?:\.\d+)?\s*(?:\/|out of)\s*\d{1,3}\b/i;
const healthWords = /\b(?:health|medical|medic(?:ine|ation)s?|illness|ill|sick|sickness|disease|diagnos(?:is|ed|es)|hospital(?:i[sz]ed)?|surgery|injur(?:y|ed|ies)|fever|covid|asthma|diabet(?:es|ic)|epilep(?:sy|tic)|cancer|pregnan(?:t|cy)|disabilit(?:y|ies)|disabled|therapy|therapist|counsell?ing|counsell?or|psychiatr\w*|psycholog\w*|depress(?:ion|ed)|anxiety|mental|prescription|doctor'?s? note|allerg(?:y|ies|ic)|treatment)\b/i;
const pronoun = /\b(?:he|she|him|his|her|hers)\b/i;
const personMarker = /\bPerson [A-Z]{1,2}\b|\(ID removed\)/;

const emptyCounts = (): GuardCounts => ({ names: 0, ids: 0, emails: 0, phones: 0, marks: 0, health: 0 });
const placeholder = (index: number) => `Person ${index < 26 ? String.fromCharCode(65 + index) : String.fromCharCode(65 + Math.floor(index / 26) - 1) + String.fromCharCode(65 + (index % 26))}`;

/** Names matcher for one college's member list. Full names match in any case; a single name part must start with a capital. */
export function nameMatcher(names: readonly string[]) {
  const full = [...new Set(names.map(name => name.replace(/\s+/g, " ").trim()).filter(name => name.length >= 3 && /\p{L}/u.test(name)))]
    .sort((a, b) => b.length - a.length);
  const parts = [...new Set(full.flatMap(name => name.split(/[\s.'-]+/)).filter(part => part.length >= 3 && /^\p{L}+$/u.test(part)
    && !commonWords.has(part.toLowerCase())))].sort((a, b) => b.length - a.length);
  const fullPattern = full.length ? new RegExp(`(?<![${letter}])(?:${full.map(name => escape(name).replace(/ /g, "\\s+")).join("|")})(?![${letter}])`, "giu") : null;
  // A part is matched as written in the list (capitalised) or in capitals, never in lower case ("asha" in a word list stays).
  const variants = parts.flatMap(part => { const cap = part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(); return [cap, part.toUpperCase()]; });
  const partPattern = variants.length ? new RegExp(`(?<![${letter}])(?:${[...new Set(variants)].map(escape).join("|")})(?![${letter}])`, "gu") : null;
  // A name part that belongs to exactly one member stands for that member, so "Asha" and "Asha Sen" get one placeholder.
  const owners = new Map<string, Set<string>>();
  for (const name of full) for (const part of name.split(/[\s.'-]+/)) {
    const key = part.toLowerCase();
    owners.set(key, (owners.get(key) ?? new Set()).add(name));
  }
  const owner = (part: string) => { const found = owners.get(part.toLowerCase()); return found?.size === 1 ? [...found][0] : null; };
  return { fullPattern, partPattern, owner };
}

type Context = { matcher: ReturnType<typeof nameMatcher>; people: Map<string, string>; byName: Map<string, string>; counts: GuardCounts };

function personFor(context: Context, matched: string) {
  const surface = context.matcher.owner(matched) ?? matched.replace(/\s+/g, " ");
  const key = surface.toLowerCase();
  let label = context.byName.get(key);
  if (!label) {
    label = placeholder(context.byName.size);
    context.byName.set(key, label);
    context.people.set(label, surface);
  }
  context.counts.names += 1;
  return label;
}

/** Removes identifiers (names, ids, emails, phones) from one text. Marks and health are handled per sentence after this. */
function identifiers(text: string, context: Context) {
  let out = text.replace(email, () => { context.counts.emails += 1; return "(email removed)"; });
  out = out.replace(usn, () => { context.counts.ids += 1; return "(ID removed)"; });
  out = out.replace(labelledId, () => { context.counts.ids += 1; return "(ID removed)"; });
  for (const phone of phones) out = out.replace(phone, () => { context.counts.phones += 1; return "(number removed)"; });
  if (context.matcher.fullPattern) out = out.replace(context.matcher.fullPattern, match => personFor(context, match));
  if (context.matcher.partPattern) out = out.replace(context.matcher.partPattern, match => personFor(context, match));
  return out;
}

const splitSentences = (text: string) => text.split(/(?<=[.!?;])\s+|\n+/);

/** Drops sentences that tie a person to marks or health. */
function sentences(text: string, context: Context) {
  const named = personMarker.test(text);
  return splitSentences(text).map(sentence => {
    const tied = personMarker.test(sentence) || (named && pronoun.test(sentence));
    if (!tied) return sentence;
    if (healthWords.test(sentence)) { context.counts.health += 1; return "(Personal health detail removed.)"; }
    if (markWords.test(sentence)) { context.counts.marks += 1; return "(Personal marks removed.)"; }
    return sentence;
  }).join(" ").replace(/\s{2,}/g, " ").trim();
}

const clean = (text: string, context: Context) => sentences(identifiers(text, context), context);
const substantive = (text: string) => text.replace(/\((?:Personal (?:marks|health detail) removed\.|ID removed|email removed|number removed)\)/g, "").replace(/[^\p{L}]/gu, "").length >= 3;

/**
 * Makes one AI request safe to send outside NEXUS, or refuses it. `names` is the college's own member list.
 * Deterministic: same input, same output.
 */
export function guardPrompt(input: GuardInput, options: { names: readonly string[] }): GuardResult {
  const context: Context = { matcher: nameMatcher(options.names), people: new Map(), byName: new Map(), counts: emptyCounts() };
  // The task itself: if it names a person (or carries an id) and is about marks, results or health, removing words cannot
  // make it safe, because the answer would be about that person.
  const task = identifiers(input.instruction, context);
  if (personMarker.test(task) && (markWords.test(task) || healthWords.test(task))) return { ok: false, reason: guardRefusals.personal_task, kind: "personal_task" };
  // Material ids are echoed back as citations, so they must already be free of personal data.
  const full = context.matcher.fullPattern ? new RegExp(context.matcher.fullPattern.source, "iu") : null;
  if (input.materials.some(({ id }) => id.search(email) >= 0 || id.search(usn) >= 0 || (full !== null && full.test(id))))
    return { ok: false, reason: guardRefusals.personal_id, kind: "personal_id" };
  const instruction = sentences(task, context);
  const materials = input.materials.map(material => ({ id: material.id, title: clean(material.title, context), text: clean(material.text, context) }))
    .filter(material => substantive(material.text));
  if (!materials.length && input.materials.length) return { ok: false, reason: guardRefusals.nothing_left, kind: "nothing_left" };
  if (!substantive(instruction)) return { ok: false, reason: guardRefusals.nothing_left, kind: "nothing_left" };
  return { ok: true, instruction, materials, removed: context.counts, people: context.people };
}

/** Puts members' names back into an answer locally, after it has come back. Nothing here is sent anywhere. */
export function restoreNames(text: string, people: ReadonlyMap<string, string>) {
  if (!people.size) return text;
  const labels = [...people.keys()].sort((a, b) => b.length - a.length);
  return text.replace(new RegExp(`\\b(?:${labels.map(escape).join("|")})\\b`, "g"), label => people.get(label) ?? label);
}

/** True when a text still holds something the guard would remove (used by tests and as a last check before sending). */
export function containsPersonalData(text: string, names: readonly string[]) {
  const context: Context = { matcher: nameMatcher(names), people: new Map(), byName: new Map(), counts: emptyCounts() };
  identifiers(text, context);
  const c = context.counts;
  return c.names + c.ids + c.emails + c.phones > 0;
}
