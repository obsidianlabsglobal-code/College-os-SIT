import { meetsMinimum, termPlan } from "../../../lib/attendance-math";
import { seeded, type Case } from "./generate";
import { alone, onTime, overlap, plan, type Plan, type Session, type Term } from "./planner";

// Runs one way of deciding, day by day, in one world. The world may differ from what was known: real effort, absences, cancelled classes.
export type World = { effort: number[]; absent: boolean[]; cancelled: boolean[] };
export type Kind = { effort?: boolean; absent?: number; cancel?: number };
export function world(c: Case, seed: number, { effort, absent = 0, cancel = 0 }: Kind): World {
  // Separate streams, so that turning one disturbance on does not change the others.
  const [a, b, d] = [seeded(seed * 3 + 1), seeded(seed * 3 + 2), seeded(seed * 3 + 3)];
  return { effort: c.term.tasks.map(() => { const x = a(); return effort ? 0.5 + x : 1; }), absent: c.term.hours.map(() => b() < absent), cancelled: c.term.sessions.map(() => d() < cancel) };
}
const calm = (c: Case): World => ({ effort: c.term.tasks.map(() => 1), absent: c.term.hours.map(() => false), cancelled: c.term.sessions.map(() => false) });

/** What the student knows on the morning of `day`. `left` is the estimated work still to do, 0 when finished. */
type Morning = { c: Case; day: number; hours: number; today: Session[]; need: (number | null)[]; coming: number[]; present: number[]; counted: number[]; left: number[]; cancelled: boolean[] };
type Choice = { attend: Session[]; work: { task: number; most: number }[] };
export type Method = { name: string; start?: (c: Case) => void; day: (m: Morning) => Choice };
export type Outcome = { workable: boolean; lost: number; late: number; days: number; peak: number };

export function run(c: Case, method: Method, w: World = calm(c)): Outcome {
  const { term } = c, first = alone(term), present = term.subjects.map(s => s.present), counted = term.subjects.map(s => s.counted);
  const real = term.tasks.map((t, i) => t.effort * w.effort[i]), done = term.tasks.map(() => 0), finished = term.tasks.map(() => false);
  let days = 0, peak = 0;
  method.start?.(c);
  for (let day = 0; day < term.hours.length; day++) {
    const hours = w.absent[day] ? 0 : term.hours[day];
    const today = term.sessions.filter(s => s.day === day && !w.cancelled[s.id]), later = term.sessions.filter(s => s.day > day);
    const need = term.subjects.map((s, i) => termPlan(present[i], counted[i], [...today, ...later].filter(x => x.subject === i).length, s.minimum).attend);
    const coming = term.subjects.map((_, i) => later.filter(x => x.subject === i && term.trip + x.len <= term.hours[x.day]).length);
    const left = term.tasks.map((t, i) => finished[i] || t.due < day ? 0 : Math.max(2, Math.ceil(t.effort - done[i])));
    const { attend, work } = method.day({ c, day, hours, today, need, coming, present, counted, left, cancelled: w.cancelled });
    // The rules hold for every method: no clash, no class on a day away, no more time than the day has, nothing after its deadline.
    let used = attend.length ? term.trip : 0;
    for (const [i, s] of attend.entries()) {
      if (!today.includes(s) || attend.slice(i + 1).some(o => o === s || overlap(o, s))) throw new Error(`${method.name}: impossible class`);
      used += s.len;
    }
    if (used > hours) throw new Error(`${method.name}: more classes than hours`);
    for (const s of today) { counted[s.subject]++; if (attend.includes(s)) present[s.subject]++; }
    if (attend.length) days++;
    for (const { task, most } of work) if (!finished[task] && term.tasks[task].due >= day) {
      const time = Math.min(hours - used, most, real[task] - done[task]);
      done[task] += time; used += time;
      if (done[task] >= real[task] - 1e-9) finished[task] = true;
    }
    peak = Math.max(peak, used);
  }
  const lost = first.need.filter((n, i) => n !== null && !meetsMinimum(present[i], counted[i], term.subjects[i].minimum)).length;
  const late = first.tasks.filter(t => !finished[t.id]).length;
  return { workable: !lost && !late, lost, late, days, peak };
}

// ---- Shared pieces of the simple rules
const ALL = Infinity;
const possible = (m: Morning) => {
  let sum = m.hours;
  const upTo = m.c.term.hours.map((h, d) => d < m.day ? 0 : d === m.day ? sum : sum += h);
  return m.c.term.tasks.filter(t => m.left[t.id] > 0 && m.left[t.id] <= upTo[t.due]);
};
/** Earliest deadline first, assignments that can still be finished before the rest. */
const edf = (m: Morning) => {
  const can = possible(m), rest = m.c.term.tasks.filter(t => m.left[t.id] > 0 && !can.includes(t));
  return [...can, ...rest].sort((a, b) => Number(rest.includes(a)) - Number(rest.includes(b)) || a.due - b.due || a.id - b.id).map(t => ({ task: t.id, most: ALL }));
};
/** Attend these in the order given, as far as they do not clash and the day has time. */
const take = (m: Morning, wanted: Session[]) => {
  const got: Session[] = [], count = m.need.map(() => 0);
  let used = m.c.term.trip;
  for (const s of wanted) if (used + s.len <= m.hours && !got.some(o => overlap(o, s)) && count[s.subject] < (m.need[s.subject] ?? 0)) { got.push(s); used += s.len; count[s.subject]++; }
  return got;
};
const calendar = (list: Session[]) => [...list].sort((a, b) => a.start - b.start || a.subject - b.subject);

const coin = new Map<string, number>();
export const B0: Method = { name: "B0 warning only", day: m => {
  const wanted = calendar(m.today).filter(s => {
    const { minimum } = m.c.term.subjects[s.subject];
    if (100 * m.present[s.subject] < minimum * m.counted[s.subject]) return true;
    const key = `${m.c.seed}|${s.id}`;
    if (!coin.has(key)) coin.set(key, seeded(m.c.seed * 1009 + s.id)());
    return coin.get(key)! < m.c.past[s.subject];
  });
  // Not told how many are enough, so not capped by it: only the day's time and clashes limit the classes.
  const got: Session[] = [];
  let used = m.c.term.trip;
  for (const s of wanted) if (used + s.len <= m.hours && !got.some(o => overlap(o, s))) { got.push(s); used += s.len; }
  return { attend: got, work: edf(m).filter(w => m.c.term.tasks[w.task].due - m.day < 3) };
} };
const untilSafe = (m: Morning) => take(m, calendar(m.today).filter(s => m.need[s.subject]));
export const B1: Method = { name: "B1 attend until safe", day: m => ({ attend: untilSafe(m), work: m.c.term.tasks.filter(t => possible(m).includes(t)).map(t => ({ task: t.id, most: ALL })) }) };
export const B3: Method = { name: "B3 attend until safe, work by due date", day: m => ({ attend: untilSafe(m), work: edf(m) }) };
export const B2: Method = { name: "B2 tightest slack first", day: m => {
  let sum = m.hours;
  const upTo = m.c.term.hours.map((h, d) => d < m.day ? 0 : d === m.day ? sum : sum += h);
  const here = m.need.map((_, i) => m.today.filter(s => s.subject === i).length);
  const items = [...calendar(m.today).filter(s => m.need[s.subject]).map(s => ({ slack: (m.coming[s.subject] + here[s.subject] - m.need[s.subject]!) / m.need[s.subject]!, s, t: -1 })),
    ...possible(m).map(t => ({ slack: (upTo[t.due] - m.left[t.id]) / m.left[t.id], s: null, t: t.id }))].sort((a, b) => a.slack - b.slack);
  const attend: Session[] = [], work: Choice["work"] = [], count = m.need.map(() => 0);
  let used = 0;
  for (const { s, t } of items) {
    if (s) {
      const cost = s.len + (attend.length ? 0 : m.c.term.trip);
      if (used + cost <= m.hours && !attend.some(o => overlap(o, s)) && count[s.subject] < m.need[s.subject]!) { attend.push(s); used += cost; count[s.subject]++; }
    } else { const most = Math.min(m.left[t], m.hours - used); if (most > 0) { work.push({ task: t, most }); used += most; } }
  }
  return { attend, work: [...work, ...edf(m)] };
} };
export const L: Method = { name: "L latest classes that suffice, work by due date", day: m => ({
  attend: take(m, calendar(m.today).filter(s => (m.need[s.subject] ?? 0) > m.coming[s.subject])), work: edf(m) }) };
export const simple = [B0, B1, B2, B3, L];

// ---- Planners
const LIMIT = { limitMs: Infinity, labels: 20_000 };                // by states, so that a run repeats exactly
type Blind = "travel" | "work" | "clashes";
export type Config = { reserve?: boolean; search?: boolean; replan?: boolean; blind?: Blind };
/** The rest of the term as it looks this morning. */
function rest(m: Morning, blind?: Blind): Term {
  const { term } = m.c, tasks = blind === "work" ? [] : term.tasks.filter(t => m.left[t.id] > 0);
  return { trip: blind === "travel" ? 0 : term.trip, hours: term.hours.slice(m.day).map((h, i) => i ? h : m.hours),
    subjects: term.subjects.map((s, i) => ({ minimum: s.minimum, present: m.present[i], counted: m.counted[i] })),
    sessions: [...m.today, ...term.sessions.filter(s => s.day > m.day)].map(s => ({ ...s, day: s.day - m.day, start: blind === "clashes" ? s.id * 100 : s.start })),
    tasks: tasks.map(t => ({ id: t.id, effort: m.left[t.id], due: t.due - m.day })) };
}
export function planner(name: string, { reserve = true, search = true, replan = true, blind }: Config = {}, seen?: (p: Plan) => void): Method {
  let kept: Plan | null = null;
  return { name, start: () => { kept = null; }, day: m => {
    if (replan || !kept) { kept = plan(rest(m, blind), { reserve, search, ...LIMIT }); seen?.(kept); }
    const keep = new Set(kept.keep), going = new Set(kept.attend), wanted = calendar(m.today.filter(s => going.has(s.id)));
    const attend: Session[] = [];
    let used = m.c.term.trip;
    for (const s of wanted) if (used + s.len <= m.hours && !attend.some(o => overlap(o, s))) { attend.push(s); used += s.len; }
    const order = edf(m);
    return { attend, work: blind === "work" ? order : [...order.filter(w => keep.has(w.task)), ...order.filter(w => !keep.has(w.task))] };
  } };
}

/**
 * Amendment 1, C3 "go unless it costs you": attend today's needed classes until safe, as today's advice says, whenever the exact plan for
 * the rest of the term still keeps as many subjects and assignments; otherwise do what the plan says for today.
 */
export function goUnless(name: string, { reserve = true, search = true }: Config = {}, seen?: (ms: number) => void): Method {
  const careful = planner(name, { reserve, search, ...LIMIT });
  const worth = (term: Term) => { const { need } = alone(term), p = plan(term, { reserve: false, search, ...LIMIT }); return { subjects: need.filter(n => n !== null).length - p.lost.length, tasks: p.keep.length, keep: p.keep }; };
  return { name, day: m => {
    const from = performance.now(), attend = untilSafe(m), whole = rest(m);
    const done = () => seen?.(performance.now() - from);
    if (!attend.length) { const out = careful.day(m); done(); return out; }
    const used = m.c.term.trip + attend.reduce((sum, s) => sum + s.len, 0);
    const gone: Term = { ...whole, sessions: whole.sessions.filter(s => s.day > 0), hours: whole.hours.map((h, i) => i ? h : h - used),
      subjects: whole.subjects.map((s, i) => ({ ...s, counted: s.counted + m.today.filter(x => x.subject === i).length, present: s.present + attend.filter(x => x.subject === i).length })) };
    const best = worth(whole), going = worth(gone);
    let out: Choice;
    if (going.subjects > best.subjects || going.subjects === best.subjects && going.tasks >= best.tasks) {
      const order = edf(m), keep = new Set(going.keep);
      out = { attend, work: [...order.filter(w => keep.has(w.task)), ...order.filter(w => !keep.has(w.task))] };
    } else out = careful.day(m);
    done();
    return out;
  } };
}

/**
 * Amendment 1, C4 "choose the work, not the classes": attends exactly as B3 does. The free hours that leaves in the rest of the term are
 * worked out by following the same advice forward, and Moore-Hodgson then says which assignments fit; those come first.
 */
export const C4: Method = { name: "C4 attend until safe, assignments that fit first", day: m => {
  const attend = untilSafe(m), { term } = m.c, free = term.hours.map(() => 0), need = [...m.need];
  const spend = (d: number, went: Session[]) => { for (const s of went) need[s.subject]!--; free[d] = (d === m.day ? m.hours : term.hours[d]) - (went.length ? term.trip : 0) - went.reduce((sum, s) => sum + s.len, 0); };
  spend(m.day, attend);
  for (let d = m.day + 1; d < term.hours.length; d++) spend(d, take({ ...m, day: d, hours: term.hours[d], need }, calendar(term.sessions.filter(s => s.day === d && need[s.subject]))));
  const keep = new Set(onTime(possible(m).map(t => ({ ...t, effort: m.left[t.id] })), free).kept.map(t => t.id)), order = edf(m);
  return { attend, work: [...order.filter(w => keep.has(w.task)), ...order.filter(w => !keep.has(w.task))] };
} };
