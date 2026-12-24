import { seeded } from "./generate";
import { overlap, type Session, type Term } from "./planner";

/** Terms small enough to try every plan: up to 12 classes in 3 to 7 days, 1 to 3 subjects, up to 4 assignments, with clashes and short days. */
export function small(seed: number): Term {
  const next = seeded(seed), int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1));
  const days = int(3, 7), count = int(1, 3), trip = int(0, 3) * 2, lens = Array.from({ length: count }, () => next() < 0.25 ? 4 : 2), sessions: Session[] = [];
  for (let k = int(3, 12); k > 0; k--) {
    const subject = int(0, count - 1), s = { id: sessions.length, subject, day: int(0, days - 1), start: 18 + 2 * int(0, 4), len: lens[subject] };
    if (!sessions.some(o => o.subject === subject && overlap(o, s))) sessions.push(s);
  }
  return { trip, sessions, hours: Array.from({ length: days }, () => next() < 0.15 ? 0 : int(4, 14)),
    subjects: lens.map((_, i) => { const n = sessions.filter(s => s.subject === i).length, counted = int(4, 12); return { counted, minimum: 75, present: Math.max(0, Math.min(counted, Math.round(0.75 * (counted + n) - next() * n))) }; }),
    tasks: Array.from({ length: int(0, 4) }, (_, id) => ({ id, effort: int(2, 16), due: int(0, days - 1) })) };
}
