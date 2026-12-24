import { alone, onTime, overlap, type Plan, type Term } from "./planner";

/** Every hard rule of the problem, checked from the term itself. Returns the first broken rule, or null. */
export function broken(term: Term, plan: Plan): string | null {
  const { need, tasks } = alone(term), went = plan.attend.map(id => term.sessions.find(s => s.id === id)!), free = [...term.hours];
  if (new Set(plan.attend).size !== plan.attend.length || went.some(s => !s)) return "unknown or repeated class";
  for (const [i, a] of went.entries()) if (went.slice(i + 1).some(b => overlap(a, b))) return "clash";
  for (const d of new Set(went.map(s => s.day))) free[d] -= term.trip;
  for (const s of went) free[s.day] -= s.len;
  if (free.some(h => h < 0)) return "more than the day's time";
  if (new Set(went.map(s => s.day)).size !== plan.days) return "wrong number of days";
  for (const [i, n] of need.entries()) if (n !== null && !plan.lost.includes(i) && went.filter(s => s.subject === i).length < n) return "a kept subject misses its minimum";
  if (plan.keep.length + plan.late.length !== tasks.length) return "an assignment is unaccounted for";
  let sum = 0;
  const upTo = free.map(h => sum += h);
  for (const [d, h] of upTo.entries()) if (term.tasks.filter(t => plan.keep.includes(t.id) && t.due <= d).reduce((a, t) => a + t.effort, 0) > h) return "a kept assignment is late";
  return null;
}

/** Every set of classes there is, for terms small enough: the best subjects lost, assignments late and days travelled. */
export function everyPlan(term: Term) {
  const { need, tasks } = alone(term), n = term.sessions.length, possible = need.filter(x => x !== null).length;
  let best = [Infinity, Infinity, Infinity];
  for (let mask = 0; mask < 1 << n; mask++) {
    const went = term.sessions.filter((_, i) => mask >> i & 1);
    if (went.some((a, i) => went.slice(i + 1).some(b => overlap(a, b)))) continue;
    const days = new Set(went.map(s => s.day)), free = [...term.hours];
    for (const d of days) free[d] -= term.trip;
    for (const s of went) free[s.day] -= s.len;
    if (free.some(h => h < 0)) continue;
    const kept = need.filter((x, i) => x !== null && went.filter(s => s.subject === i).length >= x).length;
    // Work: every set of assignments, not Moore-Hodgson, so that it is checked too.
    let sum = 0, late = tasks.length;
    const upTo = free.map(h => sum += h);
    for (let set = 0; set < 1 << tasks.length; set++) {
      const chosen = tasks.filter((_, i) => set >> i & 1);
      if (upTo.every((h, d) => chosen.filter(t => t.due <= d).reduce((a, t) => a + t.effort, 0) <= h)) late = Math.min(late, tasks.length - chosen.length);
    }
    if (onTime(tasks, free).late.length !== late) throw new Error("Moore-Hodgson disagrees with every set of assignments");
    const now = [possible - kept, late, days.size];
    if ((now[0] - best[0] || now[1] - best[1] || now[2] - best[2]) < 0) best = now;
  }
  return best;
}
