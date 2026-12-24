// covers: AD-029, SA-015, SA-016
import assert from "node:assert/strict";
import { test } from "node:test";
import { countNeighbours, layoutSeats, rollOrderSeats, type FixedSeat, type LayoutPaper, type LayoutRoom, type PlacedSeat } from "../lib/exam-seating-layout";

/** A seeded generator (mulberry32), so every run checks the same cases. */
const seeded = (seed: number) => () => {
  seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};
const id = (s: { room: string; row: number; seat: number }) => `${s.room}|${s.row}|${s.seat}`;
const room = (n: number, rows: number, perRow: number, more: Partial<LayoutRoom> = {}): LayoutRoom => ({ id: `room-${n}`, name: `Hall ${n}`, rows, perRow, capacity: null, unusable: [], easy: [], ...more });
const paper = (n: number, size: number, easy = 0): LayoutPaper => ({ id: `paper-${n}`, students: Array.from({ length: size }, (_, i) => ({ id: `s${n}-${i}`, easy: i < easy })) });
const every = (rooms: LayoutRoom[]) => rooms.flatMap(r => Array.from({ length: r.rows * r.perRow }, (_, i) => ({ room: r.id, row: Math.floor(i / r.perRow) + 1, seat: i % r.perRow + 1 }))
  .filter(s => !r.unusable.some(u => u.row === s.row && u.seat === s.seat)));

function hardRules(rooms: LayoutRoom[], papers: LayoutPaper[], seats: PlacedSeat[], label: string, easyRule = true) {
  const people = new Map(papers.flatMap(p => p.students.map(s => [s.id, { ...s, paper: p.id }] as const))), usable = new Set(every(rooms).map(id));
  assert.equal(seats.length, people.size, `${label}: everybody has a seat`);
  assert.equal(new Set(seats.map(s => s.student)).size, people.size, `${label}: one seat each`);
  assert.equal(new Set(seats.map(id)).size, seats.length, `${label}: one student in a seat`);
  for (const s of seats) {
    assert.ok(usable.has(id(s)), `${label}: ${id(s)} is usable`);
    assert.equal(s.paper, people.get(s.student)!.paper, label);
    if (easyRule && people.get(s.student)!.easy) assert.ok(rooms.find(r => r.id === s.room)!.easy.some(e => e.row === s.row && e.seat === s.seat), `${label}: an easy-to-reach seat is honoured`);
  }
  for (const r of rooms) assert.ok(r.capacity === null || seats.filter(s => s.room === r.id).length <= r.capacity, `${label}: capacity`);
}
/** Neighbours counted the slow way: every pair of students. */
function slowCount(seats: PlacedSeat[]) {
  let beside = 0, behind = 0;
  for (const [i, a] of seats.entries()) for (const b of seats.slice(i + 1)) if (a.room === b.room && a.paper === b.paper) {
    if (a.row === b.row && Math.abs(a.seat - b.seat) === 1) beside++;
    if (a.seat === b.seat && Math.abs(a.row - b.row) === 1) behind++;
  }
  return { beside, behind };
}

test("600 generated cases: every hard rule holds, refusals are true, counts are exact and the answer never varies", () => {
  const seats = { made: 0, refused: 0, kept: 0 };
  for (let seed = 1; seed <= 600; seed++) {
    const next = seeded(seed), upTo = (n: number) => Math.floor(next() * (n + 1)), label = `seed ${seed}`;
    const rooms = Array.from({ length: 1 + upTo(4) }, (_, n) => {
      const rows = 1 + upTo(6), perRow = 1 + upTo(6), all = Array.from({ length: rows * perRow }, (_, i) => ({ row: Math.floor(i / perRow) + 1, seat: i % perRow + 1 }));
      const unusable = all.filter(() => next() < 0.12), open = all.filter(s => !unusable.includes(s));
      return room(n, rows, perRow, { unusable, easy: open.filter(() => next() < 0.25), capacity: next() < 0.4 ? 1 + upTo(rows * perRow) : null });
    });
    const limit = (r: LayoutRoom) => Math.min(every([r]).length, r.capacity ?? Infinity), total = rooms.reduce((n, r) => n + limit(r), 0);
    const papers = Array.from({ length: 1 + upTo(4) }, (_, n) => { const size = upTo(Math.ceil(total / 2)); return paper(n, size, next() < 0.6 ? upTo(Math.ceil(size / 5)) : 0); });
    const students = papers.flatMap(p => p.students), needing = students.filter(s => s.easy).length;
    const layout = layoutSeats({ rooms, papers });
    const fits = students.length > 0 && students.length <= total && needing <= rooms.reduce((n, r) => n + Math.min(r.easy.length, limit(r)), 0);
    assert.equal(layout.ok, fits, `${label}: seated exactly when it can be done`);
    if (!layout.ok) { seats.refused++; assert.match(layout.reason, /^[A-Z0-9].+\.$/, label); continue; }
    seats.made++;
    hardRules(rooms, papers, layout.seats, label);
    assert.deepEqual({ beside: layout.beside, behind: layout.behind }, slowCount(layout.seats), `${label}: exact counts`);
    assert.deepEqual(layoutSeats({ rooms, papers }), layout, `${label}: same input, same seats`);
    // Holding some of these seats still, and adding a late student, moves nobody who is held.
    const fixed: FixedSeat[] = layout.seats.filter(() => next() < 0.5).map(({ student, room, row, seat }) => ({ student, room, row, seat }));
    const again = layoutSeats({ rooms, papers, fixed });
    assert.ok(again.ok, `${label}: a kept part of a good plan still fits`);
    hardRules(rooms, papers, again.seats, `${label} kept`);
    const now = new Map(again.seats.map(s => [s.student, id(s)]));
    for (const f of fixed) assert.equal(now.get(f.student), id(f), `${label}: kept seats stay`);
    seats.kept += fixed.length;
    const plain = rollOrderSeats({ rooms, papers });
    assert.ok(plain.ok);
    hardRules(rooms, papers, plain.seats, `${label} roll order`, false);
    if (!needing) assert.ok(layout.beside <= plain.beside, `${label}: never more side-by-side pairs than roll order (${layout.beside} > ${plain.beside})`);
  }
  assert.ok(seats.made > 250 && seats.refused > 50 && seats.kept > 1000, JSON.stringify(seats));
});

test("side by side comes first, then front and back, then the number of rooms", () => {
  // Two equal papers fill a room like a chessboard with nobody near their own paper.
  const board = layoutSeats({ rooms: [room(1, 6, 6)], papers: [paper(1, 18), paper(2, 18)] });
  assert.ok(board.ok); assert.deepEqual([board.beside, board.behind], [0, 0]);
  // One paper in half a room uses the empty seats as gaps.
  const gaps = layoutSeats({ rooms: [room(1, 6, 6)], papers: [paper(1, 18)] });
  assert.ok(gaps.ok); assert.deepEqual([gaps.beside, gaps.behind], [0, 0]);
  // A second room is used only when it helps.
  const two = layoutSeats({ rooms: [room(1, 6, 6), room(2, 6, 6)], papers: [paper(1, 10), paper(2, 8)] });
  assert.ok(two.ok); assert.deepEqual([two.beside, two.behind, two.rooms.length], [0, 0, 1]);
  const spread = layoutSeats({ rooms: [room(1, 6, 6), room(2, 6, 6)], papers: [paper(1, 36)] });
  assert.ok(spread.ok); assert.deepEqual([spread.beside, spread.behind, spread.rooms.length], [0, 0, 2]);
  // Six seats in a row and four students of one paper: one pair is the least possible in each of the six rows.
  const least = layoutSeats({ rooms: [room(1, 6, 6)], papers: [paper(1, 24)] });
  assert.ok(least.ok); assert.equal(least.beside, 6);
  assert.deepEqual(countNeighbours([]), { beside: 0, behind: 0 });
});

test("small rooms are compared with every possible arrangement", () => {
  let worse = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const next = seeded(seed + 5000), [rows, perRow] = [[2, 4], [3, 3], [1, 8], [2, 3]][seed % 4], size = rows * perRow;
    const a = Math.floor(next() * (size + 1)), b = Math.floor(next() * (size - a + 1));
    if (!a && !b) continue;
    let least = Infinity;
    const cells: number[] = Array(size).fill(0);
    const walk = (at: number, left: number[], cost: number) => {
      if (cost >= least) return;
      if (at === size) { if (!left[1] && !left[2]) least = cost; return; }
      for (const p of [0, 1, 2]) if (left[p]) {
        cells[at] = p; left[p]--;
        walk(at + 1, left, cost + (p && at % perRow && cells[at - 1] === p ? 1000 : 0) + (p && at >= perRow && cells[at - perRow] === p ? 1 : 0));
        left[p]++;
      }
    };
    walk(0, [size - a - b, a, b], 0);
    const layout = layoutSeats({ rooms: [room(1, rows, perRow)], papers: [paper(1, a), paper(2, b)] });
    assert.ok(layout.ok);
    assert.equal(layout.beside, Math.floor(least / 1000), `seed ${seed}: fewest side-by-side pairs possible`);
    if (layout.behind !== least % 1000) worse++;
  }
  assert.ok(worse <= 3, `front-and-back pairs above the least possible in ${worse} of 60 rooms`);
});

test("it refuses with a plain reason when it cannot be done", () => {
  const reason = (input: Parameters<typeof layoutSeats>[0]) => { const x = layoutSeats(input); assert.ok(!x.ok); return x.reason; };
  assert.match(reason({ rooms: [room(1, 2, 5)], papers: [paper(1, 11)] }), /11 students need a seat, but these rooms have 10\. Add a room/);
  assert.match(reason({ rooms: [room(1, 5, 5, { capacity: 10 })], papers: [paper(1, 11)] }), /have 10/);
  assert.match(reason({ rooms: [room(1, 5, 5, { easy: [{ row: 1, seat: 1 }] })], papers: [paper(1, 4, 2)] }), /2 students need an easy-to-reach seat, but only 1 is free/);
  assert.match(reason({ rooms: [room(1, 5, 5)], papers: [] }), /No students/);
  assert.match(reason({ rooms: [room(1, 5, 5)], papers: [paper(1, 3), { id: "other", students: [{ id: "s1-0" }] }] }), /two papers/);
  const kept = (f: FixedSeat[]) => reason({ rooms: [room(1, 2, 2, { unusable: [{ row: 1, seat: 1 }], easy: [{ row: 1, seat: 2 }] })], papers: [paper(1, 2, 1)], fixed: f });
  assert.match(kept([{ student: "s1-1", room: "room-1", row: 1, seat: 1 }]), /Row 1, seat 1 cannot be used in Hall 1/);
  assert.match(kept([{ student: "s1-0", room: "room-1", row: 2, seat: 2 }]), /easy-to-reach seat is kept in one that is not/);
  assert.match(kept([{ student: "s1-1", room: "room-1", row: 2, seat: 2 }, { student: "s1-0", room: "room-1", row: 2, seat: 2 }]), /clash/);
  assert.match(kept([{ student: "nobody", room: "room-1", row: 2, seat: 2 }]), /not on these papers/);
});

test("1,000 students in 30 rooms take under a second", () => {
  const easy = Array.from({ length: 6 }, (_, s) => ({ row: 1, seat: s + 1 }));
  for (const [papers, rows] of [[[paper(1, 1000, 30)], 6], [[paper(1, 1000, 30)], 10], [[paper(1, 420, 10), paper(2, 300, 10), paper(3, 180, 5), paper(4, 100, 5)], 6]] as const) {
    const rooms = Array.from({ length: 30 }, (_, n) => room(n, rows, 6, { easy }));
    let fastest = Infinity;
    for (let go = 0; go < 3; go++) {
      const from = performance.now(), layout = layoutSeats({ rooms, papers });
      fastest = Math.min(fastest, performance.now() - from);
      assert.ok(layout.ok); assert.equal(layout.seats.length, 1000);
    }
    assert.ok(fastest < 1000, `${Math.round(fastest)} ms`);
  }
});
