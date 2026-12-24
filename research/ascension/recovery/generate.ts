import type { Session, Subject, Task, Term } from "./planner";

// Fictional terms, exactly as PREREGISTRATION.md section 4 describes them. Hours are in half hours.
export type Stratum = "easy" | "tight" | "overloaded";
export const strata: Stratum[] = ["easy", "tight", "overloaded"];
export type Case = { seed: number; stratum: Stratum; term: Term; past: number[] };

/** mulberry32 */
export const seeded = (seed: number) => () => {
  seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};

export function generate(seed: number, stratum: Stratum): Case {
  const next = seeded(seed), int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1)), real = (a: number, b: number) => a + next() * (b - a);
  const weeks = int(3, 6), week = int(5, 6), days = weeks * 7, count = int(5, 8), labs = int(1, 2), repeat = next() < 0.3 ? labs + int(0, count - labs - 1) : -1;
  // One week's classes: starts at 9 to 12 and 2 to 4 (half hours from midnight); a lab needs two hours together.
  const taken = new Set<string>(), weekly: { subject: number; weekday: number; start: number; len: number }[] = [];
  const place = (subject: number, len: number, free: boolean) => {
    const starts = len === 4 ? [18, 22, 28] : [18, 20, 22, 24, 28, 30, 32];
    for (let go = 0; go < 500; go++) {
      const weekday = int(0, week - 1), start = starts[int(0, starts.length - 1)], cells = len === 4 ? [start, start + 2] : [start];
      if (weekly.some(w => w.subject === subject && w.weekday === weekday && w.start < start + len && start < w.start + w.len)) continue;
      if (!free && cells.some(c => taken.has(`${weekday}|${c}`))) continue;
      if (!free) for (const c of cells) taken.add(`${weekday}|${c}`);
      weekly.push({ subject, weekday, start, len });
      return;
    }
  };
  const perWeek = Array.from({ length: count }, (_, i) => i < labs ? 1 : int(3, 4));
  perWeek.forEach((n, i) => { if (i !== repeat) for (let k = 0; k < n; k++) place(i, i < labs ? 4 : 2, false); });
  if (repeat >= 0) for (let k = 0; k < perWeek[repeat]; k++) place(repeat, 2, true);
  // Time for classes, travel and work.
  const trip = int(0, 3) * 2, weekday = int(20, 26), weekend = int(12, 20), short = next() < 0.2 ? int(0, 4) : -1;
  const hours = Array.from({ length: days }, (_, d) => d % 7 >= 5 ? weekend : weekday - (d % 7 === short ? 8 : 0));
  const away = int(0, 3);
  for (let k = 0; k < away; k++) hours[int(0, weeks - 1) * 7 + int(0, week - 1)] = 0;
  const sessions: Session[] = [];
  for (let d = 0; d < days; d++) for (const w of weekly) if (w.weekday === d % 7) sessions.push({ id: sessions.length, subject: w.subject, day: d, start: w.start, len: w.len });
  // Attendance so far, from the share of the remaining classes the subject still needs.
  const minimum = next() < 0.7 ? 85 : 75, behind = stratum === "easy" ? 2 : stratum === "tight" ? int(3, 5) : count - 1;
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) { const j = int(0, i); [order[i], order[j]] = [order[j], order[i]]; }
  const past = int(5, 10), subjects: Subject[] = [];
  order.forEach((i, rank) => {
    const share = rank >= behind ? real(0.4, minimum / 100) : stratum === "overloaded" ? real(0.9, 1.08) : real(minimum / 100, 1);
    const left = perWeek[i] * weeks, counted = perWeek[i] * past;
    subjects[i] = { counted, minimum, present: Math.max(0, Math.min(counted, Math.round(minimum * (counted + left) / 100 - share * left))) };
  });
  // Assignments, scaled to the stratum's load.
  const need = (i: number) => Math.min(perWeek[i] * weeks, Math.max(0, Math.ceil((minimum * (subjects[i].counted + perWeek[i] * weeks) - 100 * subjects[i].present) / 100)));
  const teaching = new Set(sessions.map(s => s.day)).size;
  const spare = hours.reduce((a, b) => a + b, 0) - subjects.reduce((sum, _, i) => sum + need(i) * (i < labs ? 4 : 2), 0) - trip * teaching;
  const [low, high] = stratum === "easy" ? [0.2, 0.4] : stratum === "tight" ? [0.4, 0.7] : [0.7, 1.1];
  const total = real(low, high) * Math.max(0, spare), sizes = subjects.flatMap(() => Array.from({ length: int(1, 3) }, () => real(4, 20)));
  const scale = total / sizes.reduce((a, b) => a + b, 0), overdue = int(2, 4);
  // The overdue ones are a random few: sizes are independent draws, so shuffling the positions is enough.
  const places = sizes.map((_, i) => i);
  for (let i = places.length - 1; i > 0; i--) { const j = int(0, i); [places[i], places[j]] = [places[j], places[i]]; }
  const tasks: Task[] = sizes.map((size, i) => ({ id: i, effort: Math.max(2, Math.round(size * scale)), due: places[i] < overdue ? int(1, 6) : int(2, days - 1) }));
  return { seed, stratum, past: subjects.map(s => s.present / s.counted), term: { hours, trip, sessions, subjects, tasks } };
}
