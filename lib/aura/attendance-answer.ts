import { cache } from "react";
import { holidayOn, nextClasses, timetable } from "../academic-day";
import { offerings } from "../assignments";
import { attendanceExceptions } from "../attendance-exceptions";
import { studentAttendancePlans, type AttendancePlan } from "../attendance-insights";
import { attendancePercentage, classesNeeded, classesSpare, meetsMinimum, termPlan } from "../attendance-math";
import { db } from "../db";
import { dayWriter } from "../ask/dates";
import type { Scope } from "../scope";
import { namesMatching } from "../search";
import { attendanceQuestion, type AttendanceQuestion } from "./attendance-question";

// "Can I miss this class?" for the signed-in student. Every count, minimum and number of classes left comes from
// studentAttendancePlans, the function behind My academics and /timetable#attendance, and every projection from lib/attendance-math.ts,
// so AURA cannot disagree with those pages (tests/aura-attendance.test.ts). Reads only the asker's own rows; each reader checks the
// membership and roster again, so an old question reopened after leaving a course no longer finds it. Nothing is stored or changed.

type Subject = { id: string; course: string; code: string | null };
type Session = Awaited<ReturnType<typeof timetable>>[number];
export type AttendanceItem = { title: string; detail: string; href?: string };
export type AttendanceAnswer = { summary: string; items: AttendanceItem[]; source: string; notes: string[]; action: { label: string; href: string };
  /** What was understood: the intent and the subjects the numbers are about. */
  reading: { intent: AttendanceQuestion["intent"]; subjects: string[] } };

export const attendanceSource = "Your recorded attendance, the exam attendance rule and your published timetable";
const decision = "Whether you may be absent, and anything about exam eligibility or condonation, is for your college to decide. AURA only does the arithmetic.";
const every = (n: number) => n === 1 ? "the one class" : `all ${n} classes`;
const some = (k: number, n: number) => k === n ? every(n) : `at least ${k} of the ${n} classes`;
const s = (n: number, word = "class") => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;

// cache(): one page shows several past questions; each reader runs once per render.
const ownSubjects = cache(async (scope: Scope): Promise<{ subjects: Subject[]; timezone: string }> => {
  const own = (await offerings(scope)).filter(o => !o.retired && o.phase === "current");
  const { rows } = await db.query<{ id: string; code: string | null }>(`SELECT o.id,c.code FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE o.institution_id=$1 AND o.id=ANY($2::uuid[])`, [scope.institution, own.map(o => o.id)]);
  const code = new Map(rows.map(r => [r.id, r.code]));
  return { subjects: own.map(o => ({ id: o.id, course: o.course, code: code.get(o.id) ?? null })), timezone: own[0]?.timezone ?? "Asia/Kolkata" };
});
const ownPlans = cache((scope: Scope) => studentAttendancePlans(scope));
const ownWeek = cache((scope: Scope, day: string, days: 1 | 7) => timetable(scope, day, days));

// ---- Which subject ----

const roman: Record<string, string> = { i: "1", ii: "2", iii: "3", iv: "4", v: "5", vi: "6" };
const small = new Set(["and", "of", "the", "for", "in", "to", "with", "n"]);
const general = new Set(["engineering", "applied", "advanced", "basic", "introduction", "fundamentals", "principles", "elements"]);
const letters = (text: string) => text.toLowerCase().normalize("NFKD").replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean).map((w, i) => i > 0 && roman[w] || w);
const isLab = (name: string) => /\b(lab|laboratory|practicals?)\b/i.test(name);

/** Short names people use: first letters with and without small words, without "Engineering", and "m3" for "Mathematics III". */
function shortNames(name: string) {
  const all = letters(name.replace(/\bfor\b.*$/i, "")), big = all.filter(w => !small.has(w)), rest = big.filter(w => !general.has(w));
  const first = (words: string[]) => words.map(w => /^\d+$/.test(w) ? w : w[0]).join("");
  return new Set([first(big), first(all), first(all).replace(/a/g, (a, at) => all[at] === "and" ? "n" : a), first(rest)].filter(x => x.length > 1));
}

type Found = { mentions: Subject[][]; unknown: string | null; read: [string, string][]; loose: string[] };

/** The subjects the words point to. Several candidates for one mention stay several: the student picks, nothing is guessed. */
async function findSubjects(scope: Scope, subjects: Subject[], q: AttendanceQuestion): Promise<Found> {
  const known = subjects.map(x => ({ x, words: letters(x.course), short: shortNames(x.course), plain: isLab(x.course) ? shortNames(x.course.replace(/\b(lab|laboratory|practicals?)\b/ig, "")) : new Set<string>(),
    code: x.code?.toLowerCase().replace(/[^a-z0-9]/g, "") }));
  const direct = (word: string) => known.flatMap((k, i) => k.words.some(w => w === word || word.length >= 3 && (w.startsWith(word) || word.length >= 4 && word.endsWith("s") && w.startsWith(word.slice(0, -1))))
    || k.short.has(word) || k.plain.has(word) || k.code === word ? [i] : []);
  const words = q.words.map(w => letters(w).join("")).filter(Boolean);
  const hits = new Map(words.map(w => [w, direct(w)]));
  // Close typos and related words, by the search box's own rule. Not tried on stray words beside "this class" or in a long message.
  const pointed = new Set(q.named.map(w => letters(w).join("")));
  const typed = [...new Set(words.filter(w => !hits.get(w)!.length && !/^\d+$/.test(w) && (pointed.has(w) || (!q.when || q.when.kind === "day" || q.when.kind === "weekday") && words.length <= 4)))];
  const read: [string, string][] = [];
  if (typed.length && subjects.length) (await namesMatching(scope, typed, subjects.map(x => x.course))).forEach((rows, i) => {
    const best = rows[0]?.score ?? 0;
    hits.set(typed[i], rows.filter(r => r.score >= best - 0.15).map(r => r.i));
    if (rows.length) read.push([typed[i], ""]);
  });
  const groups: { ids: number[]; text: string[] }[] = [];
  for (const word of words) {
    const now = hits.get(word)!, last = groups.at(-1), both = last?.ids.filter(i => now.includes(i)) ?? [];
    if (!now.length) continue;
    if (last && both.length) { last.ids = both; last.text.push(word); } else if (!/^\d+$/.test(word)) groups.push({ ids: now, text: [word] });
  }
  const mentions = groups.map(g => {
    const bare = (i: number) => subjects[i].course.replace(/\b(lab|laboratory|practicals?)\b/ig, "").trim().toLowerCase();
    // "Physics" where both Applied Physics and Applied Physics Lab are on: without the word lab the figures are the subject's own. Which of the two is missed is still asked. Two different names stay a question.
    const twins = q.intent !== "miss" && !q.lab && g.ids.length === 2 && bare(g.ids[0]) === bare(g.ids[1]) ? g.ids.filter(i => !isLab(subjects[i].course)) : g.ids;
    const text = g.text.join(""), candidates = q.lab && g.ids.some(i => isLab(subjects[i].course)) ? g.ids.filter(i => isLab(subjects[i].course)) : twins.length ? twins : g.ids;
    const exact = candidates.filter(i => known[i].short.has(text) || known[i].code === text || known[i].words.join("") === text || known[i].words.filter(w => !small.has(w)).join("") === text);
    return (exact.length === 1 ? exact : candidates).map(i => subjects[i]);
  });
  const unique = mentions.filter((m, i) => mentions.findIndex(o => o.map(x => x.id).join() === m.map(x => x.id).join()) === i);
  return { mentions: unique, unknown: unique.length || !q.named.length ? null : q.named.join(" "),
    // Words that stand for no subject here: a number among them, or any word when no class or day is named, may hold what was asked.
    loose: words.filter(word => !groups.some(g => g.text.includes(word))),
    read: read.map(([word]): [string, string] => [word, groups.find(g => g.text.includes(word))?.ids.map(i => subjects[i].course).join(" or ") ?? ""]).filter(([, name]) => name) };
}

/** Whether this message is an attendance question of this student's: by its wording, or because it names one of their own subjects. */
export async function isAttendanceQuestion(scope: Scope, message: string) {
  const q = scope.role === "student" ? attendanceQuestion(message) : null;
  if (!q || q.sure) return !!q;
  const { subjects } = await ownSubjects(scope);
  if (q.about) return (await findSubjects(scope, subjects, { ...q, words: [q.about], named: [q.about], lab: false })).mentions.length > 0;
  return (await findSubjects(scope, subjects, q)).mentions.length > 0;
}

// ---- The arithmetic, in words ----

/** The projections for one subject, each checked again by counting before it is shown. Throws rather than answer with a wrong number. */
export function project(present: number, counted: number, remaining: number | null, aim: number) {
  const needed = classesNeeded(present, counted, aim), term = remaining === null ? null : termPlan(present, counted, remaining, aim);
  const ok = (p: number, c: number) => c === 0 || meetsMinimum(p, c, aim);
  if (needed !== null && (!ok(present + needed, counted + needed) || needed > 0 && ok(present + needed - 1, counted + needed - 1))) throw new Error("attendance check failed: in a row");
  if (term && remaining !== null && counted + remaining > 0) {
    const reach = (attend: number) => meetsMinimum(present + attend, counted + remaining, aim);
    if (term.attend === null ? reach(remaining) : !reach(term.attend) || term.attend > 0 && reach(term.attend - 1)) throw new Error("attendance check failed: rest of term");
  }
  return { needed, term, spare: classesSpare(present, counted, aim) };
}

const aimWords = (aim: number, plan: AttendancePlan) => aim === plan.minimum ? `the ${aim}% needed` : `${aim}%`;
const now = (p: AttendancePlan) => p.counted ? `${p.present} of ${p.counted}, ${attendancePercentage(p.present, p.counted)}%` : "No classes counted yet";

/** What missing `n` classes does. `scheduled` of them are among the classes left this term. */
function effect(p: AttendancePlan, n: number, scheduled: number, aim: number | null, it: string) {
  const counted = p.counted + n, percent = attendancePercentage(p.present, counted)!;
  const first = `If you miss ${it} you will have ${p.present} of ${counted}, which is ${percent}%`;
  if (aim === null) { const none = "The college hasn't set the attendance minimum for this subject's exam yet, so there is no number to compare it with."; return { text: `${first}. ${none}`, short: none, below: false, counted, percent }; }
  const left = p.remaining === null ? null : Math.max(0, p.remaining - scheduled), { needed, term, spare } = project(p.present, counted, left, aim);
  const goal = aimWords(aim, p), below = !meetsMinimum(p.present, counted, aim);
  const row = needed === null ? "" : `You would then have to attend the next ${needed === 1 ? "one" : `${needed} in a row`} to be back at ${aim}%.`;
  const after = left === 0 && !below ? "No other class is scheduled this term." : below
    ? term && term.attend === null ? left ? `Even attending ${every(left)} left after that would get you only ${term.best}%.` : `No other class is scheduled this term, so you would finish on ${term.best}%.`
      : `${row}${term && left ? ` To finish the term at ${aim}% you would need ${some(term.attend!, left)} left after that.` : ""}`
    : term && left ? term.miss ? `You could then miss up to ${term.miss} of the ${s(left)} left after that and still finish at ${aim}% or above.` : `You could then not miss any of the ${s(left)} left after that.`
      : spare ? `You could then miss ${spare} more in a row before going below.` : "Missing one more after that would take you below.";
  return { text: `${first}, ${below ? "below" : "still at or above"} ${goal}. ${after}`.trim(), short: `${below ? "Below" : "Still at or above"} ${goal}. ${after}`.trim(), below, counted, percent };
}

function spareWords(p: AttendancePlan, aim: number | null) {
  if (aim === null) return { count: null, text: p.advice };
  const { term, spare, needed } = project(p.present, p.counted, p.remaining, aim);
  if (!term || p.remaining === null) return { count: spare, text: !p.counted ? "No classes are counted yet and the rest of the term's timetable isn't published, so this can't be counted."
    : needed ? `None right now: you are below ${aim}%. Attend the next ${needed === 1 ? "one" : `${needed} in a row`} to reach it.` : needed === null ? `None: ${aim}% can no longer be reached.`
    : spare ? `You can miss ${spare} in a row from now and stay at ${aim}% or above.` : `None right now: missing the next one takes you below ${aim}%.` };
  if (term.best === null) return { count: 0, text: "No classes are recorded or scheduled yet." };
  if (term.attend === null) return { count: 0, text: `None. Even attending ${every(p.remaining)} left gets you only ${term.best}%.` };
  if (!p.remaining) return { count: 0, text: `No more classes are scheduled this term. You finish at ${aim}% or above.` };
  // An absence inside an approved exception is not counted, so it makes no other absence possible: those classes are left out of the number.
  const away = Math.min(p.excused_ahead ?? 0, p.remaining), free = p.remaining - away;
  if (away) { const miss = Math.min(term.miss, termPlan(p.present, p.counted, free, aim).miss);
    return { count: miss, text: `${every(away)[0].toUpperCase()}${every(away).slice(1)} in your approved leave ${away === 1 ? "is" : "are"} not counted if you miss ${away === 1 ? "it" : "them"}. ${miss ? `Of the other ${free} left you can miss up to ${miss} and still finish at ${aim}% or above, if you attend the rest.` : free ? `You can't miss any of the other ${free} left.` : "No other class is left this term."}` }; }
  const next = term.miss && !meetsMinimum(p.present, p.counted + 1, aim) ? ` Missing the very next one would put you at ${attendancePercentage(p.present, p.counted + 1)}% until you catch up.` : "";
  return { count: term.miss, text: term.miss ? `You can miss up to ${term.miss} of the ${s(p.remaining)} left and still finish at ${aim}% or above${term.attend ? `, if you attend the other ${term.attend}` : ""}.${next}` : `You can't miss any of the ${s(p.remaining)} left.` };
}

function goalWords(p: AttendancePlan, aim: number) {
  const { term, needed } = project(p.present, p.counted, p.remaining, aim);
  if (!term || p.remaining === null) return { yes: needed !== null, text: !p.counted ? "No classes are counted yet and the rest of the term's timetable isn't published, so this can't be counted."
    : needed === null ? `No. You have missed a class, so ${aim}% can't be reached.` : needed ? `${aim}% is possible if you attend the next ${needed === 1 ? "one" : `${needed} in a row`}.` : `You are at ${aim}% or above now.` };
  if (term.best === null) return { yes: false, text: "No classes are recorded or scheduled yet." };
  if (term.attend === null) return { yes: false, text: p.remaining ? `No. Even attending ${every(p.remaining)} left gets you only ${term.best}%, not ${aim}%.` : `No. No more classes are scheduled this term, so you finish on ${term.best}%.` };
  if (!p.remaining) return { yes: true, text: `Yes. No more classes are scheduled this term and you are at ${aim}% or above.` };
  if (!term.attend) return { yes: true, text: `Yes, you finish at ${aim}% or above even if you miss ${every(p.remaining)} left.` };
  return { yes: true, text: term.miss ? `${aim}% is possible if you attend at least ${term.attend} of the ${s(p.remaining)} left. That lets you miss ${term.miss}.` : `${aim}% is possible only if you attend ${every(p.remaining)} left.` };
}

// ---- The answer ----

const dayOf = (at: Date, timezone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short" }).format(at);
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** The classes a question points at, from the published timetable, as seen at the moment it was asked. */
async function pickClasses(scope: Scope, q: AttendanceQuestion, wanted: Set<string>, asked: Date, timezone: string) {
  const today = dayOf(asked, timezone), when = q.when ?? { kind: "this" as const };
  let from = today, days: 1 | 7 = 1, until = "9999";
  if (when.kind === "day") from = plus(today, when.offset);
  else if (when.kind === "weekday") from = plus(today, (when.day - weekday(today) + 7) % 7 || (when.next ? 7 : 0));
  else if (when.kind === "week") { const monday = plus(today, -((weekday(today) + 6) % 7)); days = 7; from = when.next ? plus(monday, 7) : today; until = plus(monday, when.next ? 13 : 6); }
  else days = 7;
  const minutes = (x: Session) => { const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false }).format(x.start).split(":").map(Number); return h % 24 * 60 + m; };
  const all = (await ownWeek(scope, from, days)).filter(x => { const d = dayOf(x.start, timezone); return d >= from && d <= until; });
  const live = all.filter(x => x.state !== "cancelled");
  const suits = (x: Session) => (!wanted.size || wanted.has(x.offering_id)) && (!q.lab || wanted.size > 0 || isLab(x.course) || x.section.includes(" · "))
    && (q.at === null || (q.at === "first" || q.at === "last" ? (day => day.at(q.at === "first" ? 0 : -1)?.id === x.id)(live.filter(o => dayOf(o.start, timezone) === dayOf(x.start, timezone)))
      : q.at === "morning" ? minutes(x) < 720 : q.at === "afternoon" ? minutes(x) >= 720 : minutes(x) <= q.at && q.at < minutes(x) + (+x.finish - +x.start) / 60_000 || Math.floor(minutes(x) / 60) * 60 === q.at));
  const one = when.kind === "this" || when.kind === "next";
  const chosen = one ? live.filter(x => suits(x) && (when.kind === "next" ? x.start > asked : x.finish > asked)).slice(0, q.count ?? 1) : live.filter(suits);
  return { from, days, one, chosen, cancelled: one ? [] : all.filter(x => x.state === "cancelled" && suits(x) && !live.some(o => o.offering_id === x.offering_id && +o.start === +x.start)) };
}

/** The student's answer. `asked` is when the question was typed, so "tomorrow" in an old question stays that day; the numbers are today's. */
export async function attendanceAnswer(scope: Scope, query: string, message: string, asked = new Date()): Promise<AttendanceAnswer> {
  const q = attendanceQuestion(message);
  if (!q || scope.role !== "student") throw new Error("not an attendance question");
  const [{ subjects, timezone }, plans] = await Promise.all([ownSubjects(scope), ownPlans(scope)]);
  const plan = new Map(plans.map(p => [p.offering_id, p]));
  const attendanceLink = `/timetable?${query}#attendance`;
  const answer = (summary: string, items: AttendanceItem[], on: Subject[], notes: string[] = [], decide = true): AttendanceAnswer => ({ summary, items, source: attendanceSource,
    notes: [...notes, ...(decide ? [decision] : [])], reading: { intent: q.intent, subjects: on.map(x => x.id) },
    action: on.length === 1 ? { label: "Open this subject in My academics", href: `/academics?${query}#subject-${on[0].id}` } : { label: "Open My academics", href: `/academics?${query}#subjects` } });
  const own = subjects.filter(x => plan.has(x.id));
  if (!own.length) return answer("You are not on any subject yet, so there is no attendance to work with. Your HOD or the college office adds the subjects of your class.", [], [], [], false);

  const found = await findSubjects(scope, own, q);
  const current = (x: Subject): AttendanceItem => ({ title: x.course, detail: now(plan.get(x.id)!), href: attendanceLink });
  if (found.unknown && !q.unsure) return answer(`I couldn't find "${found.unknown.slice(0, 60)}" among your subjects. Ask again with one of these names.`, own.map(current), [], [], false);
  const unclear = found.mentions.find(m => m.length > 1);
  if (unclear) return answer("I'm not sure which subject you mean. Ask again with the full name of one of these.", unclear.map(current), unclear, [], false);
  const picked = found.mentions.map(m => m[0]), labs = own.filter(x => isLab(x.course));
  const on = picked.length ? picked : q.intent === "miss" && q.lab && (q.count !== null || q.rest) && labs.length ? labs : own;
  const notes = found.read.map(([word, name]) => `I read "${word.slice(0, 40)}" as ${name}.`);
  const aimOf = (p: AttendancePlan) => q.goal ?? p.minimum;
  const caveats = (about: Subject[]) => {
    const p = about.map(x => plan.get(x.id)!), out: string[] = [], one = about.length === 1, excused = p.filter(x => x.excused);
    if (q.goal !== null && p.some(x => x.minimum !== null && x.minimum > q.goal!)) out.push(`You asked about ${q.goal}%. The college's own minimum is ${[...new Set(p.flatMap(x => x.minimum !== null && x.minimum > q.goal! ? [x.minimum] : []))].join("% or ")}%.`);
    if (q.assumed) out.push(`I read ${q.goal}% as attendance, not marks.`);
    for (const x of excused.slice(0, 3)) out.push(`${one ? "" : `${x.course}: `}${s(x.excused, "absence")} excused by an approved exception or bus delay ${x.excused === 1 ? "is" : "are"} not counted.`);
    if (p.some(x => x.remaining === null)) out.push(`${one ? "" : `${p.filter(x => x.remaining === null).map(x => x.course).join(", ")}: `}the rest of this term's timetable isn't published yet, so I can't say how many classes are left.`.replace(/^t/, "T"));
    for (const x of p.filter(x => x.frozen).slice(0, 3)) out.push(`${one ? "" : `${x.course}: `}${x.advice}`);
    out.push("Classes your teacher hasn't marked yet are not in these numbers.");
    return out;
  };
  const source = (p: AttendancePlan) => p.minimum === null ? "Not set by the college yet" : `${p.minimum}%, ${p.minimum_source}`;
  const rows = (p: AttendancePlan): AttendanceItem[] => [{ title: "Now", detail: now(p), href: attendanceLink }, { title: "Needed", detail: source(p) },
    { title: "Classes left this term", detail: p.remaining === null ? "Not known: the timetable isn't published to the end of the term" : `${p.remaining} in your published timetable` }];

  if (q.intent !== "miss") {
    const words = (p: AttendancePlan) => { const aim = aimOf(p); return q.intent === "goal" && aim !== null ? goalWords(p, aim).text : q.intent === "spare" ? spareWords(p, aim).text : p.advice; };
    if (on.length === 1) return answer(`${on[0].course}: ${words(plan.get(on[0].id)!)}`, rows(plan.get(on[0].id)!), on, [...notes, ...caveats(on)]);
    const ranked = [...on].sort((a, b) => { const [x, y] = [plan.get(a.id)!, plan.get(b.id)!]; return (x.counted ? x.present / x.counted : 2) - (y.counted ? y.present / y.counted : 2) || a.course.localeCompare(b.course); });
    const aims = [...new Set(on.map(x => aimOf(plan.get(x.id)!)))], aim = aims.length === 1 && aims[0] !== null ? `${aims[0]}%` : "the minimum";
    const lead = q.intent === "goal" ? (yes => `${yes} of your ${s(on.length, "subject")} can still finish at ${aim} or above. Lowest first:`)(on.filter(x => { const p = plan.get(x.id)!, a = aimOf(p); return a !== null && goalWords(p, a).yes; }).length)
      : q.intent === "spare" ? `How many classes you can miss in each subject and still finish at ${aim} or above. Lowest attendance first:`
      : `What each subject needs from now on${aim === "the minimum" ? "" : ` to finish at ${aim}`}. Lowest attendance first:`;
    return answer(lead, ranked.map(x => ({ title: `${x.course}: ${now(plan.get(x.id)!)}`, detail: words(plan.get(x.id)!), href: attendanceLink })), on, [...notes, ...caveats(on)]);
  }

  // Something about how many classes, or which, was not understood. Never answer for fewer classes than were asked about: say so,
  // show how many can be missed at all, and ask again.
  const askBack = () => answer("I'm not sure which classes you mean, so I haven't counted them. Ask again with a number of classes, all remaining classes, today, tomorrow, one weekday, this week or next week. How many you can miss in all:",
    on.map(x => ({ title: `${x.course}: ${now(plan.get(x.id)!)}`, detail: spareWords(plan.get(x.id)!, aimOf(plan.get(x.id)!)).text, href: attendanceLink })), on, [...notes, ...caveats(on)]);
  const simple = !q.when && q.count === null && !q.rest;
  if (q.unsure || q.total && q.count !== null && picked.length !== 1 || q.both && picked.length !== 2 && !(q.when && q.when.kind !== "this" && q.when.kind !== "next") || q.perDay && !picked.length
    || found.loose.some(word => /\d/.test(word)) || simple && found.loose.length || q.lab && !picked.length && !labs.length && (q.count !== null || q.rest)) return askBack();
  // Every class left this term.
  if (q.rest) {
    if (on.some(x => plan.get(x.id)!.remaining === null)) return askBack();
    const each = on.map(x => { const p = plan.get(x.id)!, n = p.remaining!; return { x, p, n, e: effect(p, n, n, aimOf(p), n === 1 ? "the one class left" : `all ${n} classes left`) }; }).filter(r => r.n);
    if (!each.length) return answer("No more classes are scheduled this term, so there is nothing left to miss.", on.map(current), on, [...notes, ...caveats(on)]);
    if (each.length === 1) return answer(`${each[0].x.course}: ${lower(each[0].e.text)}`, rows(each[0].p), [each[0].x], [...notes, ...caveats([each[0].x])]);
    return answer("What missing every class left this term would do in each subject:", each.map(r => ({ title: `${r.x.course}: ${r.p.present} of ${r.e.counted}, ${r.e.percent}%`, detail: r.e.short, href: attendanceLink })), each.map(r => r.x), [...notes, ...caveats(each.map(r => r.x))]);
  }
  if (q.perDay && q.count !== null) notes.push("I counted one class a day. If a day has two, count both.");

  const written = dayWriter(dayOf(asked, timezone), timezone), time = { format: written.moment }, date = { format: written.dayOf };
  const label = (x: Session) => `${x.course} on ${time.format(x.start)}`;
  // "Miss 3 classes" of a subject, or of every subject: the next ones, whichever days they fall on.
  if (q.count !== null && (picked.length || !q.when && !q.at)) {
    const n = q.count, each = on.map(x => { const p = plan.get(x.id)!, scheduled = Math.min(n, p.remaining ?? n); return { x, p, e: effect(p, n, scheduled, aimOf(p), n === 1 ? "one class" : `${n} classes`), few: p.remaining !== null && p.remaining < n }; });
    const few = each.filter(r => r.few).map(r => `${r.x.course} has only ${s(r.p.remaining!)} left in the published timetable.`);
    if (each.length === 1) return answer(`${each[0].x.course}: ${lower(each[0].e.text)}`, rows(each[0].p), on, [...notes, ...few, ...caveats(on)]);
    return answer(`What missing ${s(n)} would do in each subject:`, each.map(r => ({ title: `${r.x.course}: ${r.p.present} of ${r.e.counted}, ${r.e.percent}%`, detail: r.e.short, href: attendanceLink })), on, [...notes, ...few.slice(0, 3), ...caveats(on)]);
  }

  const clock = new Date();
  const { from, days, one, chosen, cancelled } = await pickClasses(scope, q, new Set(picked.map(x => x.id)), asked, timezone);
  let sessions = chosen.filter(x => plan.has(x.offering_id));
  if (!sessions.length && one && picked.length && q.at === null) sessions = (await nextClasses(scope)).filter(x => picked.some(y => y.id === x.offering_id) && x.finish > asked).slice(0, 1);
  // Named subjects are each about their own next class, not only the earliest of them.
  else if (one && picked.length > 1) sessions = (await nextClasses(scope)).filter(x => picked.some(y => y.id === x.offering_id));
  if (q.count !== null && sessions.length !== q.count) return askBack();
  if (cancelled.length) notes.push(`${cancelled.map(label).join("; ")} ${cancelled.length === 1 ? "is" : "are"} cancelled, so there is nothing to miss.`);
  if (!sessions.length) {
    if (picked.length && one) {
      const p = plan.get(picked[0].id)!, e = effect(p, 1, 0, aimOf(p), "one class");
      return answer(`I can't see a coming ${picked[0].course} class in your published timetable. ${e.text}`, rows(p), [picked[0]], [...notes, ...caveats([picked[0]])]);
    }
    const next = (await nextClasses(scope)).filter(x => plan.has(x.offering_id) && x.finish > clock)[0];
    const span = one ? "in the next seven days" : days === 7 ? "in that week" : `on ${date.format(new Date(`${from}T12:00:00Z`))}`;
    return answer(`There is no class ${picked.length ? `of ${picked.map(x => x.course).join(" or ")} ` : ""}to miss ${span} in your published timetable.`, next ? [{ title: "Your next class", detail: `${label(next)}, ${next.room}`, href: `/timetable?${query}&session=${next.id}#class-details` }] : [], picked, notes, false);
  }
  // Classes that can no longer change the numbers, or that would not count: already marked, over, on a holiday, or excused.
  const dates = [...new Set(sessions.map(x => dayOf(x.start, timezone)))];
  const [{ rows: holidays }, exceptions] = await Promise.all([db.query<{ day: string; title: string | null }>(`SELECT to_char(x.day,'YYYY-MM-DD') AS day,${holidayOn("x.day")} AS title FROM unnest($2::date[]) AS x(day)`, [scope.institution, dates]), attendanceExceptions(scope)]);
  const settled: AttendanceItem[] = [], open: Session[] = [];
  for (const x of sessions) {
    const on = dayOf(x.start, timezone), holiday = holidays.find(h => h.day === on)?.title, p = plan.get(x.offering_id)!, href = `/timetable?${query}&session=${x.id}#class-details`;
    if (x.state === "conducted") settled.push({ title: label(x), href, detail: x.attendance === "present" ? `You are already marked present, and it is in your numbers: ${now(p)}.`
      : x.attendance ? `Attendance is already taken: you are marked ${x.attendance}. Your numbers now: ${now(p)}.` : "This class was held, but there is no attendance mark for you." });
    else if (x.finish <= clock) settled.push({ title: label(x), href, detail: `This class is over and its attendance isn't marked yet. Your numbers now: ${now(p)}.` });
    else if (holiday) settled.push({ title: label(x), href, detail: `That day is a holiday (${holiday}), so the class is not counted.` });
    else if (exceptions.some(e => e.state === "approved" && on >= e.starts_on && on <= e.ends_on)) settled.push({ title: label(x), href, detail: `You have an approved exception for that day, so an absence would not be counted. Your numbers stay ${now(p)}.` });
    else open.push(x);
  }
  const about = (list: Session[]) => own.filter(o => list.some(x => x.offering_id === o.id));
  if (!open.length) return answer(settled.length === 1 ? `${settled[0].title}: ${lower(settled[0].detail)}` : "None of these classes can change your numbers now:", settled.length === 1 ? rows(plan.get(sessions[0].offering_id)!) : settled, about(sessions), [...notes, ...caveats(about(sessions))]);
  const each = about(open).map(x => {
    const p = plan.get(x.id)!, classes = open.filter(o => o.offering_id === x.id), future = classes.filter(c => c.start >= clock).length;
    return { x, p, classes, e: effect(p, classes.length, future, aimOf(p), classes.length === 1 ? "it" : `these ${classes.length}`) };
  }).sort((a, b) => +a.classes[0].start - +b.classes[0].start);
  if (each.length === 1 && !settled.length) {
    const { x, p, classes, e } = each[0];
    return answer(`${classes.length === 1 ? label(classes[0]) : `${x.course}, ${classes.length} classes`}: ${lower(e.text)}`,
      [{ title: classes.length === 1 ? "The class" : "The classes", detail: classes.map(c => `${time.format(c.start)}, ${c.room}`).join("; ").slice(0, 400), href: `/timetable?${query}&session=${classes[0].id}#class-details` }, ...rows(p)], [x], [...notes, ...caveats([x])]);
  }
  const was = (r: typeof each[number]) => { const aim = aimOf(r.p); return aim !== null && r.p.counted > 0 && !meetsMinimum(r.p.present, r.p.counted, aim); };
  const drop = each.filter(r => r.e.below && !was(r)).map(r => r.x.course), already = each.filter(was).map(r => r.x.course), names = (list: string[]) => list.length > 2 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list.join(" and ");
  const span = !one && days === 1 ? ` on ${date.format(open[0].start)}` : "";
  return answer(`You have ${s(open.length)}${span}. If you miss ${open.length === 2 ? "both" : "all of them"}: ${drop.length ? `${names(drop)} would go below what is needed` : "no other subject would go below what is needed"}${already.length ? `, and ${names(already)} ${already.length === 1 ? "is" : "are"} already below` : ""}.`,
    [...each.map(r => ({ title: `${r.x.course}: ${r.p.present} of ${r.e.counted}, ${r.e.percent}%`, detail: `${r.classes.map(c => time.format(c.start)).join("; ").slice(0, 200)}. ${r.e.short}`, href: `/timetable?${query}&session=${r.classes[0].id}#class-details` })), ...settled],
    each.map(r => r.x), [...notes, ...caveats(each.map(r => r.x))]);
}
const lower = (text: string) => text.replace(/^(If|This|That|You|Attendance)\b/, w => w === "You" ? "you" : w.toLowerCase());
