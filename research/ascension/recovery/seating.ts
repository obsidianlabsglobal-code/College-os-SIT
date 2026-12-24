// npx tsx research/ascension/recovery/seating.ts: exam seating against roll order, a manual column method and the proven minimum.
import { writeFileSync } from "node:fs";
import { countNeighbours, layoutSeats, rollOrderSeats, type LayoutPaper, type LayoutRoom, type PlacedSeat } from "../../../lib/exam-seating-layout";
import { seeded } from "./generate";

const room = (n: number, rows: number, perRow: number): LayoutRoom => ({ id: `r${n}`, name: `Hall ${n}`, rows, perRow, capacity: null, unusable: [], easy: [] });
const paper = (n: number, size: number): LayoutPaper => ({ id: `p${n}`, students: Array.from({ length: size }, (_, i) => ({ id: `${n}-${i}` })) });

/** By hand: rooms in order, column by column, each column the largest paper left that is not the one in the column before. */
export function columns(rooms: LayoutRoom[], papers: LayoutPaper[]) {
  const left = papers.map(p => p.students.map(s => s.id)), seats: PlacedSeat[] = [];
  for (const r of rooms) {
    let before = -1;
    for (let seat = 1; seat <= r.perRow; seat++) {
      const pick = () => left.reduce((a, q, i) => q.length && i !== before && (a < 0 || q.length > left[a].length) ? i : a, -1);
      let now = -1;
      for (let row = 1; row <= r.rows; row++) {
        if (now < 0 || !left[now].length) now = pick() >= 0 ? pick() : left.findIndex(q => q.length);
        if (now < 0) return seats;
        seats.push({ student: left[now].shift()!, paper: papers[now].id, room: r.id, row, seat });
      }
      before = now;
    }
  }
  return seats;
}

/** The least possible (side by side, then front and back) for one room: every arrangement, seats taken one by one, equal states joined. */
export function least(rows: number, perRow: number, sizes: number[]) {
  const all = [rows * perRow - sizes.reduce((a, b) => a + b, 0), ...sizes];
  let states = new Map([[JSON.stringify([[], all]), 0]]);
  for (let at = 0; at < rows * perRow; at++) {
    const next = new Map<string, number>();
    for (const [key, cost] of states) {
      const [last, left] = JSON.parse(key) as [number[], number[]];
      left.forEach((n, p) => {
        if (!n) return;
        const beside = p && at % perRow && last.at(-1) === p ? 1000 : 0, behind = p && at >= perRow && last[0] === p ? 1 : 0;
        const k = JSON.stringify([[...last, p].slice(-perRow), left.map((x, i) => i === p ? x - 1 : x)]), c = cost + beside + behind;
        if (c < (next.get(k) ?? Infinity)) next.set(k, c);
      });
    }
    states = next;
  }
  const best = Math.min(...states.values());
  return { beside: Math.floor(best / 1000), behind: best % 1000 };
}

function main() {
  const names = ["layoutSeats", "roll order", "columns by hand"], rows: Record<string, number[][]> = Object.fromEntries(names.map(n => [n, []])), ms: number[] = [];
  const one: number[][] = [];
  for (let seed = 30_001; seed <= 30_200; seed++) {
    const next = seeded(seed), int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1)), students = int(60, 600), count = int(1, 5), wanted = students * (1.05 + 0.95 * next());
    const weights = Array.from({ length: count }, () => 0.2 + next()), total = weights.reduce((a, b) => a + b, 0), sizes = weights.map(w => Math.floor(students * w / total));
    sizes[0] += students - sizes.reduce((a, b) => a + b, 0);
    const papers = sizes.map((s, i) => paper(i, s)), rooms: LayoutRoom[] = [];
    for (let seats = 0; seats < wanted;) { const r = room(rooms.length, int(5, 8), int(4, 8)); rooms.push(r); seats += r.rows * r.perRow; }
    const from = performance.now(), plan = layoutSeats({ rooms, papers });
    ms.push(performance.now() - from);
    const roll = rollOrderSeats({ rooms, papers });
    if (!plan.ok || !roll.ok) throw new Error(`seed ${seed}`);
    [plan.seats, roll.seats, columns(rooms, papers)].forEach((seats, i) => {
      if (seats.length !== students || new Set(seats.map(s => `${s.room}|${s.row}|${s.seat}`)).size !== students) throw new Error(`seed ${seed} ${names[i]}`);
      const n = countNeighbours(seats);
      rows[names[i]].push([100 * n.beside / students, 100 * n.behind / students, new Set(seats.map(s => s.room)).size, n.beside]);
    });
    one.push([count, wanted / students]);
  }
  const r = (x: number) => Math.round(100 * x) / 100, mean = (list: number[]) => r(list.reduce((a, b) => a + b, 0) / list.length);
  const interval = (list: number[]) => { const next = seeded(777), m = Array.from({ length: 10_000 }, () => { let s = 0; for (let i = 0; i < list.length; i++) s += list[Math.floor(next() * list.length)]; return s / list.length; }).sort((a, b) => a - b); return [mean(list), r(m[250]), r(m[9750])]; };
  const table = (keep: (i: number) => boolean) => Object.fromEntries(names.map(n => { const list = rows[n].filter((_, i) => keep(i)); return [n, { slots: list.length, besidePer100: interval(list.map(x => x[0])), behindPer100: interval(list.map(x => x[1])), rooms: mean(list.map(x => x[2])), slotsWithNoSidePair: list.filter(x => !x[3]).length }]; }));
  const small = { cases: 0, besideAtMinimum: 0, bothAtMinimum: 0, worstBehindGap: 0, behindGap: 0 };
  for (let seed = 31_001; seed <= 31_200; seed++) {
    const next = seeded(seed), int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1)), shapes = [[2, 3], [3, 3], [2, 4], [3, 4], [4, 3], [4, 4], [2, 6], [5, 3]], [rs, per] = shapes[int(0, 7)], sizes: number[] = [];
    for (let k = int(1, 3), free = rs * per; k > 0 && free > 0; k--) { const s = int(1, free); sizes.push(s); free -= s; }
    const low = least(rs, per, sizes), plan = layoutSeats({ rooms: [room(1, rs, per)], papers: sizes.map((s, i) => paper(i, s)) });
    if (!plan.ok) throw new Error(`seed ${seed}`);
    if (plan.beside < low.beside || plan.beside === low.beside && plan.behind < low.behind) throw new Error("below the proven minimum");
    small.cases++;
    if (plan.beside === low.beside) { small.besideAtMinimum++; const gap = plan.behind - low.behind; small.behindGap += gap; small.worstBehindGap = Math.max(small.worstBehindGap, gap); if (!gap) small.bothAtMinimum++; }
  }
  ms.sort((a, b) => a - b);
  const out = { all: table(() => true), onePaper: table(i => one[i][0] === 1), severalPapers: table(i => one[i][0] > 1), worseThanRoll: rows.layoutSeats.filter((x, i) => x[3] > rows["roll order"][i][3]).length,
    worseThanColumns: rows.layoutSeats.filter((x, i) => x[3] > rows["columns by hand"][i][3]).length, moreRoomsThanColumns: rows.layoutSeats.filter((x, i) => x[2] > rows["columns by hand"][i][2]).length, ms: { p50: r(ms[99]), p95: r(ms[189]), max: r(ms[199]) }, small };
  writeFileSync(new URL("./results/seating.json", import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
  console.log(JSON.stringify(out));
}
if (process.argv[1]?.endsWith("seating.ts")) main();
