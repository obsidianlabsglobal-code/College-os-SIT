// Who sits where, worked out from plain values only (no database, no clock, no randomness): the same input always gives the
// same seats. Hard rules: one seat per student, one student per seat, only usable seats, never more students than the room's
// capacity, and a student who needs an easy-to-reach seat gets one. If that cannot be done the answer is a plain reason.
// Then, in this order: as few students as possible beside someone writing the same paper, as few as possible directly in
// front of or behind one, and as few rooms as possible. Seats left empty are used as gaps.

export type SeatRef = { row: number; seat: number };
export type LayoutRoom = { id: string; name: string; rows: number; perRow: number; capacity: number | null; unusable: SeatRef[]; easy: SeatRef[] };
/** One paper (course): everyone writing it, in roll order, whichever section they are in. */
export type LayoutPaper = { id: string; students: { id: string; easy?: boolean }[] };
export type FixedSeat = SeatRef & { student: string; room: string };
export type PlacedSeat = SeatRef & { student: string; paper: string; room: string };
export type Neighbours = { beside: number; behind: number };
export type Layout = { ok: true; seats: PlacedSeat[]; rooms: string[] } & Neighbours | { ok: false; reason: string; student?: string };

const BESIDE = 1 << 16;                  // one pair side by side outweighs any number of front/behind pairs here
const TRIES = 1_200_000;                 // seat swaps looked at in total, so the time is bounded without a clock

/** Pairs of students writing the same paper who sit side by side, and directly in front of or behind each other. */
export function countNeighbours(seats: readonly PlacedSeat[]): Neighbours {
  const paperAt = new Map(seats.map(s => [`${s.room}|${s.row}|${s.seat}`, s.paper]));
  let beside = 0, behind = 0;
  for (const s of seats) {
    if (paperAt.get(`${s.room}|${s.row}|${s.seat + 1}`) === s.paper) beside++;
    if (paperAt.get(`${s.room}|${s.row + 1}|${s.seat}`) === s.paper) behind++;
  }
  return { beside, behind };
}

type Grid = { room: number[]; row: number[]; seat: number[]; easy: boolean[]; beside: Int32Array; behind: Int32Array; at: Map<string, number>; size: number; free: number[] };
/** Every usable seat of every room, in room, row, seat order, with its neighbours (-1: none, or a seat not in use). */
function grid(rooms: readonly LayoutRoom[]): Grid {
  const g = { room: [] as number[], row: [] as number[], seat: [] as number[], easy: [] as boolean[], at: new Map<string, number>(), free: [] as number[] };
  rooms.forEach((room, index) => {
    const closed = new Set(room.unusable.map(s => `${s.row}|${s.seat}`)), easy = new Set(room.easy.map(s => `${s.row}|${s.seat}`));
    let usable = 0;
    for (let row = 1; row <= room.rows; row++) for (let seat = 1; seat <= room.perRow; seat++) {
      if (closed.has(`${row}|${seat}`)) continue;
      g.at.set(`${index}|${row}|${seat}`, g.room.length);
      g.room.push(index); g.row.push(row); g.seat.push(seat); g.easy.push(easy.has(`${row}|${seat}`));
      usable++;
    }
    g.free.push(Math.min(usable, room.capacity ?? usable));
  });
  const size = g.room.length, beside = new Int32Array(size * 2), behind = new Int32Array(size * 2);
  for (let s = 0; s < size; s++) {
    const near = (row: number, seat: number) => g.at.get(`${g.room[s]}|${g.row[s] + row}|${g.seat[s] + seat}`) ?? -1;
    beside[2 * s] = near(0, -1); beside[2 * s + 1] = near(0, 1); behind[2 * s] = near(-1, 0); behind[2 * s + 1] = near(1, 0);
  }
  return { ...g, size, beside, behind };
}

type Person = { id: string; paper: number; easy: boolean };
type Problem = { rooms: readonly LayoutRoom[]; papers: readonly LayoutPaper[]; fixed?: readonly FixedSeat[] };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function check({ rooms, papers, fixed = [] }: Problem) {
  const refuse = (reason: string, student?: string) => ({ ok: false as const, reason, student });
  for (const room of rooms) if (![room.rows, room.perRow].every(n => Number.isInteger(n) && n >= 1)) return refuse(`${room.name} needs at least one row and one seat.`);
  const people: Person[] = [], index = new Map<string, number>();
  for (const [paper, { students }] of papers.entries()) for (const s of students) {
    if (index.has(s.id)) return refuse("A student is on two papers at this time.", s.id);
    index.set(s.id, people.length);
    people.push({ id: s.id, paper, easy: !!s.easy });
  }
  if (!people.length) return refuse("No students are on these papers yet.");
  const g = grid(rooms), held = new Map<number, number>(), placed = new Set<number>(), left = [...g.free];
  for (const f of fixed) {
    const room = rooms.findIndex(r => r.id === f.room), seat = g.at.get(`${room}|${f.row}|${f.seat}`), person = index.get(f.student);
    if (person === undefined) return refuse("A student with a kept seat is not on these papers.", f.student);
    if (seat === undefined) return refuse(`Row ${f.row}, seat ${f.seat} cannot be used${room < 0 ? "" : ` in ${rooms[room].name}`}.`, f.student);
    if (held.has(seat) || placed.has(person)) return refuse("Two kept seats clash.", f.student);
    if (people[person].easy && !g.easy[seat]) return refuse("A student who needs an easy-to-reach seat is kept in one that is not.", f.student);
    held.set(seat, person); placed.add(person);
    if (--left[room] < 0) return refuse(`${rooms[room].name} has more students than its ${plural(g.free[room], "seat")}.`);
  }
  const waiting = people.flatMap((p, i) => placed.has(i) ? [] : [i]);
  const seats = left.reduce((sum, n) => sum + n, 0), need = waiting.filter(i => people[i].easy).length;
  if (seats < waiting.length) return refuse(`${plural(people.length, "student needs", "students need")} a seat, but these rooms have ${g.free.reduce((sum, n) => sum + n, 0)}. Add a room or more seats.`);
  const easyLeft = rooms.map(() => 0);
  for (let s = 0; s < g.size; s++) if (g.easy[s] && !held.has(s)) easyLeft[g.room[s]]++;
  const easy = easyLeft.map((n, r) => Math.min(n, left[r]));
  if (easy.reduce((sum, n) => sum + n, 0) < need) return refuse(`${plural(need, "student needs", "students need")} an easy-to-reach seat, but only ${plural(easy.reduce((sum, n) => sum + n, 0), "is", "are")} free. Mark more seats as easy to reach, or add a room.`);
  return { ok: true as const, people, g, held, waiting, left, easy, need };
}

export function layoutSeats(problem: Problem): Layout {
  const checked = check(problem);
  if (!checked.ok) return checked;
  const { people, g, held, waiting, left, easy, need } = checked;
  const { rooms, papers } = problem;
  const heldRooms = new Set([...held.keys()].map(s => g.room[s]));
  // Rooms already in use first, then the biggest, so that a short list of rooms is tried before a long one.
  const order = rooms.map((_, i) => i).sort((a, b) => Number(heldRooms.has(b)) - Number(heldRooms.has(a)) || g.free[b] - g.free[a] || a - b);
  let fewest = 0;
  for (let seats = 0, reach = 0; fewest < order.length && (fewest < heldRooms.size || seats < waiting.length || reach < need); fewest++) {
    seats += left[order[fewest]]; reach += easy[order[fewest]];
  }
  const budget = { left: TRIES };
  const solve = (count: number, share: number) => {
    const open = new Set(order.slice(0, count));
    const limit = { left: Math.min(share, budget.left) }, before = limit.left;
    // Two starting patterns: a chessboard (nobody of one paper beside or behind another), and every second column.
    const best = [(s: number) => (g.row[s] + g.seat[s]) % 2, (s: number) => (g.seat[s] + 1) % 2]
      .map(colour => arrange(g, people, papers.length, held, waiting, left, open, colour, limit)).reduce((a, b) => b.cost < a.cost ? b : a);
    budget.left -= before - limit.left;
    return best;
  };
  let best = solve(order.length, TRIES / 4);
  for (let count = fewest; count < order.length; count++) {
    const next = solve(count, TRIES / 8);
    if (next.cost <= best.cost) { best = next; break; }
  }
  const seats = inRollOrder(best.who, g, people, held).map(({ s, person }) =>
    ({ student: people[person].id, paper: papers[people[person].paper].id, room: rooms[g.room[s]].id, row: g.row[s], seat: g.seat[s] }));
  return { ok: true, seats, rooms: rooms.filter(r => seats.some(s => s.room === r.id)).map(r => r.id), ...countNeighbours(seats) };
}

/** One attempt with the open rooms and one starting pattern, then swaps that lower the cost. */
function arrange(g: Grid, people: Person[], papers: number, held: Map<number, number>, waiting: number[], left: number[], open: Set<number>,
  colour: (s: number) => number, limit: { left: number }) {
  const who = new Int32Array(g.size).fill(-1), paper = new Int32Array(g.size).fill(-1), room = [...left];
  const put = (s: number, person: number) => { who[s] = person; paper[s] = people[person].paper; };
  for (const [s, person] of held) put(s, person);
  // What a student of paper p would cost in seat s, if seat `other` held paper q.
  const cost = (s: number, p: number, other = -1, q = -1) => {
    if (p < 0) return 0;
    const same = (n: number) => n >= 0 && (n === other ? q : paper[n]) === p ? 1 : 0;
    return BESIDE * (same(g.beside[2 * s]) + same(g.beside[2 * s + 1])) + same(g.behind[2 * s]) + same(g.behind[2 * s + 1]);
  };
  const seats: number[] = [];
  for (const wanted of [0, 1]) for (let s = 0; s < g.size; s++) if (open.has(g.room[s]) && who[s] < 0 && colour(s) === wanted) seats.push(s);
  // Students who need an easy-to-reach seat choose first, and only among those seats.
  const queues: number[][] = Array.from({ length: papers }, () => []);
  for (const person of waiting) {
    if (!people[person].easy) { queues[people[person].paper].push(person); continue; }
    let seat = -1, lowest = Infinity;
    for (const s of seats) if (g.easy[s] && who[s] < 0 && room[g.room[s]] > 0) {
      const c = cost(s, people[person].paper);
      if (c < lowest) { seat = s; lowest = c; if (!c) break; }
    }
    put(seat, person); room[g.room[seat]]--;
  }
  // The biggest paper fills one colour of the pattern first; the rest follow. A seat may stay empty while enough remain.
  const queue = queues.filter(q => q.length).sort((a, b) => b.length - a.length || people[a[0]].paper - people[b[0]].paper);
  const next = queue.map(() => 0);
  let remaining = queue.reduce((sum, q) => sum + q.length, 0);
  const fill = (spare: boolean) => {
    const usable = seats.filter(s => who[s] < 0);
    const after = room.map(() => 0);
    for (const s of usable) after[g.room[s]]++;
    let ahead = after.reduce((sum, n, r) => sum + Math.min(n, room[r]), 0);
    for (const s of usable) {
      if (!remaining) return;
      const r = g.room[s];
      if (!room[r]) continue;
      let pick = -1, lowest = Infinity;
      for (let i = 0; i < queue.length; i++) if (next[i] < queue[i].length) {
        const c = cost(s, people[queue[i][0]].paper);
        if (c < lowest) { pick = i; lowest = c; if (!c) break; }
      }
      const before = Math.min(after[r], room[r]);
      after[r]--;
      const without = ahead - before + Math.min(after[r], room[r]);
      if (spare && lowest && without >= remaining) { ahead = without; continue; }
      put(s, queue[pick][next[pick]++]); room[r]--; remaining--;
      ahead = ahead - before + Math.min(after[r], room[r]);
    }
  };
  fill(true);
  fill(false);
  // Swap a crowded seat with whichever other seat (taken or empty) lowers the cost most, until nothing helps.
  const movable = seats;
  for (let improved = true; improved && limit.left > 0;) {
    improved = false;
    for (const s of movable) {
      const p = paper[s];
      if (p < 0 || !cost(s, p)) continue;
      let to = -1, lowest = 0;
      for (const t of movable) {
        const q = paper[t];
        if (q === p) continue;
        if (people[who[s]].easy && !g.easy[t]) continue;
        if (q < 0 ? g.room[t] !== g.room[s] && !room[g.room[t]] : people[who[t]].easy && !g.easy[s]) continue;
        const change = cost(t, p, s, q) + cost(s, q, t, p) - cost(s, p) - cost(t, q);
        if (change < lowest) { lowest = change; to = t; }
      }
      limit.left -= movable.length;
      if (to >= 0) {
        const [a, b] = [who[s], who[to]];
        put(to, a);
        if (b >= 0) put(s, b); else { who[s] = -1; paper[s] = -1; room[g.room[s]]++; room[g.room[to]]--; }
        improved = true;
      }
      if (limit.left <= 0) break;
    }
  }
  let total = 0;
  for (let s = 0; s < g.size; s++) total += cost(s, paper[s]);
  return { who, cost: total / 2 };
}

/** The pattern decides which paper sits where; within a paper the students then follow roll order through the rooms. */
function inRollOrder(who: Int32Array, g: Grid, people: Person[], held: Map<number, number>) {
  const seated = [...who].flatMap((person, s) => person < 0 ? [] : [{ s, person }]);
  const groups = new Map<string, { s: number; person: number }[]>();
  for (const x of seated) if (!held.has(x.s)) {
    const key = `${people[x.person].paper}|${people[x.person].easy}`;
    if (!groups.get(key)?.push(x)) groups.set(key, [x]);
  }
  for (const group of groups.values()) {
    const inOrder = group.map(x => x.person).sort((a, b) => a - b);
    group.forEach((x, i) => { x.person = inOrder[i]; });
  }
  return seated;
}

/** For comparison only: fills the rooms in the order given, row by row, one paper after another in roll order. It keeps to
 * usable seats and capacity but ignores easy-to-reach seats (`missedEasy` counts those students) and who sits near whom. */
export function rollOrderSeats(problem: Omit<Problem, "fixed">): Layout & { missedEasy?: number } {
  const checked = check({ ...problem, papers: problem.papers.map(p => ({ ...p, students: p.students.map(s => ({ id: s.id })) })) });
  if (!checked.ok) return checked;
  const { people, g } = checked, room = [...g.free], seats: PlacedSeat[] = [];
  const needs = new Set(problem.papers.flatMap(p => p.students.filter(s => s.easy).map(s => s.id)));
  let missedEasy = 0;
  for (let s = 0; s < g.size && seats.length < people.length; s++) {
    if (!room[g.room[s]]) continue;
    room[g.room[s]]--;
    const person = people[seats.length];
    if (needs.has(person.id) && !g.easy[s]) missedEasy++;
    seats.push({ student: person.id, paper: problem.papers[person.paper].id, room: problem.rooms[g.room[s]].id, row: g.row[s], seat: g.seat[s] });
  }
  return { ok: true, seats, rooms: problem.rooms.filter(r => seats.some(s => s.room === r.id)).map(r => r.id), missedEasy, ...countNeighbours(seats) };
}
