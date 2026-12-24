import { termPlan } from "../../../lib/attendance-math";

// Recovery planner (INV-003): which of the remaining classes to attend and which assignments to finish when not everything fits.
// Plain values in, a plan out: no database, no clock except the time limit, no randomness. The problem and the order of goals are in
// PREREGISTRATION.md: keep as many subjects as possible at their minimum, then finish as many assignments on time as possible,
// then (optional) keep some spare classes, then travel on as few days as possible. Time is counted in half hours.

export type Session = { id: number; subject: number; day: number; start: number; len: number };
export type Subject = { present: number; counted: number; minimum: number };
export type Task = { id: number; effort: number; due: number };   // `due` is the last day work can be done on it
export type Term = { hours: number[]; trip: number; sessions: Session[]; subjects: Subject[]; tasks: Task[] };
export type Plan = {
  attend: number[]; keep: number[]; lost: number[]; late: number[]; days: number;
  proven: boolean;                                                // nothing better exists for subjects, assignments and days
  reserve: boolean; ms: number;
};
type Label = { key: number; late: number; q: number; days: number; from: Label | null; went: number[] | null; dropped: number[] | null };

export const overlap = (a: Session, b: Session) => a.day === b.day && a.start < b.start + b.len && b.start < a.start + a.len;

/** Classes each subject still needs (null: out of reach even alone) and the assignments that can be finished if nothing else is done. */
export function alone(term: Term) {
  const need = term.subjects.map((s, i) => {
    const own = term.sessions.filter(x => x.subject === i);
    const { attend } = termPlan(s.present, s.counted, own.length, s.minimum);
    if (attend === null) return null;
    const byDay = new Map<number, number>();
    for (const x of own) if (term.trip + x.len <= term.hours[x.day]) byDay.set(x.day, Math.min((byDay.get(x.day) ?? 0) + 1, most(own, x.day, term)));
    return attend <= [...byDay.values()].reduce((a, b) => a + b, 0) ? attend : null;
  });
  let sum = 0;
  const upTo = term.hours.map(h => sum += h);
  return { need, tasks: term.tasks.filter(t => t.effort <= upTo[t.due]) };
}
/** The most classes of one subject that fit in one day (they never overlap within a subject). */
function most(own: Session[], day: number, term: Term) {
  const here = own.filter(x => x.day === day);
  return here.length ? Math.min(here.length, Math.floor((term.hours[day] - term.trip) / here[0].len)) : 0;
}

/** Moore-Hodgson: with this much time free up to each day, the assignments to give up so that the most are on time. */
export function onTime(tasks: readonly Task[], free: readonly number[]) {
  const upTo: number[] = [];
  free.reduce((sum, h, d) => upTo[d] = sum + h, 0);
  const kept: Task[] = [], late: Task[] = [];
  let sum = 0, short = 0;
  for (const t of [...tasks].sort((a, b) => a.due - b.due || a.effort - b.effort)) {
    kept.push(t); sum += t.effort;
    if (sum > upTo[t.due]) {
      short += sum - upTo[t.due];
      const worst = kept.reduce((a, b) => b.effort > a.effort ? b : a);
      kept.splice(kept.indexOf(worst), 1); late.push(worst); sum -= worst.effort;
    }
  }
  return { kept, late, short };
}

type Setup = { term: Term; byDay: Session[][]; plain: boolean[]; size: number[]; tasks: Task[] };
function setup(term: Term, tasks: Task[]): Setup {
  const byDay = term.hours.map(() => [] as Session[]);
  for (const s of term.sessions) byDay[s.day].push(s);
  const plain = byDay.map((list, d) => list.reduce((sum, s) => sum + s.len, term.trip) <= term.hours[d] && !list.some((a, i) => list.slice(i + 1).some(b => overlap(a, b))));
  return { term, byDay, plain, size: term.subjects.map((_, i) => term.sessions.find(s => s.subject === i)?.len ?? 0), tasks };
}

/** The sets of still-needed classes worth attending on a day: no clash, within the day's time, and nothing more could be added. */
function choices(x: Setup, day: number, left: readonly number[]): Session[][] {
  const count = left.map(() => 0);
  if (x.plain[day]) {
    const all = x.byDay[day].filter(s => left[s.subject] > count[s.subject] && ++count[s.subject]);
    return all.length ? [all] : [];
  }
  const list = x.byDay[day].filter(s => left[s.subject] > 0), found: Session[][] = [], room = x.term.hours[day] - x.term.trip, now: Session[] = [];
  const fits = (s: Session, used: number) => used + s.len <= room && count[s.subject] < left[s.subject] && !now.some(o => overlap(o, s));
  const walk = (at: number, used: number) => {
    if (at === list.length) { if (now.length && !list.some(s => !now.includes(s) && fits(s, used))) found.push([...now]); return; }
    const s = list[at];
    if (fits(s, used)) { now.push(s); count[s.subject]++; walk(at + 1, used + s.len); now.pop(); count[s.subject]--; }
    walk(at + 1, used);
  };
  walk(0, 0);
  return found;
}

type Draft = { lost: number[]; late: number[]; short: number; days: number; went: (Session[] | null)[] };
const better = (a: Draft, b: Draft) => (a.lost.length - b.lost.length || a.late.length - b.late.length || a.short - b.short || a.days - b.days) < 0;

/** Attend only on the open days, from the last day back, so that early days stay free for work that is due first. */
function draft(x: Setup, need: readonly (number | null)[], open: readonly boolean[]): Draft {
  const goal = need.map(n => n ?? 0), lost: number[] = [];
  for (;;) {
    const left = [...goal], went: (Session[] | null)[] = x.byDay.map(() => null), free = [...x.term.hours], ahead = left.map(() => 0);
    for (const s of x.term.sessions) if (open[s.day]) ahead[s.subject]++;
    let days = 0;
    for (let d = x.byDay.length - 1; d >= 0; d--) {
      if (open[d]) {
        const options = choices(x, d, left);
        const worth = (o: Session[]) => o.reduce((sum, s) => sum + left[s.subject] / Math.max(1, ahead[s.subject]), 0);
        const pick = options.length > 1 ? options.reduce((a, b) => worth(b) > worth(a) ? b : a) : options[0];
        if (pick) { went[d] = pick; days++; free[d] -= x.term.trip; for (const s of pick) { left[s.subject]--; free[d] -= s.len; } }
        for (const s of x.byDay[d]) ahead[s.subject]--;
      }
    }
    const missing = left.reduce((a, n, i) => n > (left[a] ?? 0) ? i : a, -1);
    if (missing >= 0) { lost.push(missing); goal[missing] = 0; continue; }
    const work = onTime(x.tasks, free);
    return { lost, late: work.late.map(t => t.id), short: work.short, days, went };
  }
}

/** The heuristic: start by travelling every day, then drop, add or swap days while the plan gets better. */
function repair(x: Setup, need: readonly (number | null)[], evaluations = 1500): Draft {
  const teaching = x.byDay.flatMap((list, d) => list.some(s => need[s.subject]) ? [d] : []), open = x.byDay.map(() => false);
  for (const d of teaching) open[d] = true;
  let best = draft(x, need, open), left = evaluations;
  const attempt = (...flip: number[]) => {
    for (const d of flip) open[d] = !open[d];
    const next = draft(x, need, open);
    left--;
    if (better(next, best)) { best = next; return true; }
    for (const d of flip) open[d] = !open[d];
    return false;
  };
  for (let go = true; go && left > 0;) {
    go = false;
    for (const d of teaching) if (left > 0 && attempt(d)) go = true;
    if (!go) search: for (const a of teaching) for (const b of teaching) if (open[a] && !open[b]) {
      if (left <= 0) break search;
      if (attempt(a, b)) { go = true; break search; }
    }
  }
  return best;
}

type Limit = { until: number; labels: number };
/**
 * Exact search from the last day back, for a fixed set of subjects to keep. A state is the classes still needed, the hours of work that
 * must be done before this day (`q`), the assignments given up and the days travelled. Attending a needed class late is never worse
 * than attending it early (same length), so on a day of travel every needed class that fits is attended. Returns null when nothing
 * better than `bar` exists, "limit" when time ran out.
 */
function exact(x: Setup, goal: readonly number[], bar: { late: number; days: number }, limit: Limit): Draft | null | "limit" {
  const { term, byDay, size } = x, days = byDay.length, n = goal.length;
  const base: number[] = [];
  goal.reduce((b, g, i) => { base[i] = b; return b * (g + 1); }, 1);
  const before: number[][] = [goal.map(() => 0)], time = [0], widest: number[] = [0];
  for (let d = 0; d < days; d++) {
    const row = [...before[d]];
    let can = 0;
    for (const s of byDay[d]) if (goal[s.subject] && term.trip + s.len <= term.hours[d]) { row[s.subject]++; can++; }
    before.push(row); time.push(time[d] + term.hours[d]); widest.push(Math.max(widest[d], can));
  }
  const perDay = goal.map((_, i) => Math.max(1, ...byDay.map(list => list.filter(s => s.subject === i).length)));
  const due = byDay.map(() => [] as Task[]);
  for (const t of x.tasks) due[t.due].push(t);
  for (const list of due) list.sort((a, b) => b.effort - a.effort);
  // Fewest assignments that must be given up among those due before day d, even with every hour free.
  const doomed = [0];
  for (let d = 1; d <= days; d++) doomed.push(onTime(x.tasks.filter(t => t.due < d), term.hours).late.length);
  const left = goal.map(() => 0);
  const read = (key: number) => { for (let i = n - 1; i >= 0; i--) { left[i] = Math.floor(key / base[i]); key -= left[i] * base[i]; } };
  let made = 0;
  for (let allowed = doomed[days]; allowed <= bar.late; allowed++) {
    const most = allowed === bar.late ? bar.days - 1 : days;
    let layer = new Map<number, Label[]>();
    const start = goal.reduce((sum, g, i) => sum + g * base[i], 0);
    layer.set(start, [{ key: start, late: 0, q: 0, days: 0, from: null, went: null, dropped: null }]);
    for (let d = days - 1; d >= 0 && layer.size; d--) {
      const next = new Map<number, Label[]>();
      const add = (from: Label, key: number, res: readonly number[], late: number, q: number, gone: number, went: number[] | null, dropped: number[] | null) => {
        if (late + doomed[d] > allowed) return;
        let hours = 0, all = 0, need = 0;
        for (let i = 0; i < n; i++) if (res[i]) {
          if (res[i] > before[d][i]) return;
          hours += res[i] * size[i]; all += res[i]; need = Math.max(need, Math.ceil(res[i] / perDay[i]));
        }
        if (all) need = Math.max(need, Math.ceil(all / widest[d]));
        if (gone + need > most || q + hours + need * term.trip > time[d]) return;
        const list = next.get(key);
        if (!list) { next.set(key, [{ key, late, q, days: gone, from, went, dropped }]); made++; return; }
        for (const o of list) if (o.late <= late && o.q <= q && o.days <= gone) return;
        const keep = list.filter(o => o.late < late || o.q < q || o.days < gone);
        keep.push({ key, late, q, days: gone, from, went, dropped }); made++;
        next.set(key, keep);
      };
      for (const [key, list] of layer) {
        if (made > limit.labels || performance.now() > limit.until) return "limit";
        read(key);
        const res = [...left];
        const moves: { key: number; res: number[]; free: number; went: number[] | null }[] = [{ key, res, free: term.hours[d], went: null }];
        for (const option of choices(x, d, res)) {
          const after = [...res];
          let k = key, free = term.hours[d] - term.trip;
          for (const s of option) { after[s.subject]--; k -= base[s.subject]; free -= s.len; }
          moves.push({ key: k, res: after, free, went: option.map(s => s.id) });
        }
        // Which of the assignments due today to give up: every subset, small ones being kept first when equal in number.
        for (let give = 0; give < 1 << due[d].length; give++) {
          let hours = 0, gone = 0;
          due[d].forEach((t, i) => { if (give >> i & 1) gone++; else hours += t.effort; });
          const dropped = give ? due[d].filter((_, i) => give >> i & 1).map(t => t.id) : null;
          for (const o of list) if (o.late + gone <= allowed) for (const m of moves)
            add(o, m.key, m.res, o.late + gone, Math.max(0, o.q + hours - m.free), o.days + (m.went ? 1 : 0), m.went, dropped);
        }
      }
      layer = next;
    }
    const ends = (layer.get(0) ?? []).filter(o => o.q === 0);
    if (ends.length) {
      const end = ends.reduce((a, b) => (b.late - a.late || b.days - a.days) < 0 ? b : a);
      const byId = new Map(term.sessions.map(s => [s.id, s])), went: (Session[] | null)[] = byDay.map(() => null), late: number[] = [];
      for (let o: Label | null = end; o?.from; o = o.from) {
        if (o.went) { const list = o.went.map(id => byId.get(id)!); went[list[0].day] = list; }
        if (o.dropped) late.push(...o.dropped);
      }
      return { lost: [], late, short: 0, days: end.days, went };
    }
  }
  return null;
}

/** All ways to keep `size` of the subjects in `from`. */
function* subsets(from: readonly number[], size: number, at = 0): Generator<number[]> {
  if (!size) { yield []; return; }
  for (let i = at; i <= from.length - size; i++) for (const rest of subsets(from, size - 1, i + 1)) yield [from[i], ...rest];
}

function solve(x: Setup, need: readonly (number | null)[], limit: Limit, search: boolean): { best: Draft; proven: boolean } {
  let best = repair(x, need), proven = search;
  if (!search) return { best, proven: false };
  const possible = need.flatMap((n, i) => n === null ? [] : [i]);
  for (let size = possible.length; size >= possible.length - best.lost.length; size--) {
    let found = size === possible.length - best.lost.length;
    for (const kept of subsets(possible, size)) {
      const lost = possible.filter(i => !kept.includes(i)), goal = need.map((n, i) => kept.includes(i) ? n ?? 0 : 0);
      const bar = lost.length < best.lost.length ? { late: x.tasks.length, days: x.byDay.length + 1 } : { late: best.late.length, days: best.days };
      const next = exact(x, goal, bar, limit);
      if (next === "limit") proven = false; else if (next) { best = { ...next, lost }; found = true; }
    }
    if (found) break;
  }
  return { best, proven };
}

const SPARE = 0.15;                                               // reserve: this share of the needed classes, rounded up
export function plan(term: Term, { limitMs = 1000, reserve = true, search = true, labels = 400_000 } = {}): Plan {
  const from = performance.now(), limit = { until: from + limitMs, labels }, { need, tasks } = alone(term), x = setup(term, tasks);
  let { best, proven } = solve(x, need, limit, search), spare = false;
  if (reserve) {
    const kept = need.map((n, i) => n === null || best.lost.includes(i) ? null : n), has = kept.map(() => 0);
    for (const s of term.sessions) if (term.trip + s.len <= term.hours[s.day]) has[s.subject]++;
    const more = kept.map((n, i) => n === null ? null : Math.min(has[i], n + Math.ceil(SPARE * n)));
    const next = solve(x, more, limit, search);
    if (!next.best.lost.length && next.best.late.length <= best.late.length) { best = { ...next.best, lost: best.lost }; proven &&= next.proven; spare = true; }
  }
  const out = new Set(best.late);
  return { attend: best.went.flatMap(list => list?.map(s => s.id) ?? []), keep: tasks.filter(t => !out.has(t.id)).map(t => t.id), lost: best.lost, late: best.late,
    days: best.days, proven, reserve: spare, ms: performance.now() - from };
}
