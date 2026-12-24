// covers: INV-003
// The research planner in research/ascension/recovery (see docs/operation-nexus-ascension/RESEARCH_EXPERIMENTS.md). No page uses it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { broken, everyPlan } from "../research/ascension/recovery/check";
import { generate, strata } from "../research/ascension/recovery/generate";
import { onTime, plan, type Term } from "../research/ascension/recovery/planner";
import { B0, B1, B2, B3, C4, goUnless, L, planner, run, world } from "../research/ascension/recovery/simulate";
import { small } from "../research/ascension/recovery/small";

test("400 small terms: the exact plan equals the best of every possible plan, and no plan breaks a rule", () => {
  const seen = { clean: 0, late: 0, lost: 0 };
  for (let seed = 1; seed <= 400; seed++) {
    const term = small(seed), best = everyPlan(term), exact = plan(term, { reserve: false, limitMs: Infinity }), label = `seed ${seed}`;
    assert.ok(exact.proven, label);
    assert.deepEqual([exact.lost.length, exact.late.length, exact.days], best, label);
    for (const options of [{ reserve: false }, { reserve: true }, { search: false }, { limitMs: 0 }]) {
      const p = plan(term, options);
      assert.equal(broken(term, p), null, `${label} ${JSON.stringify(options)}`);
      assert.ok((p.lost.length - best[0] || p.late.length - best[1]) >= 0, `${label}: nothing beats the exact plan`);
    }
    const spare = plan(term, { reserve: true, limitMs: Infinity });
    assert.deepEqual([spare.lost.length, spare.late.length], best.slice(0, 2), `${label}: spare classes never cost a subject or an assignment`);
    if (best[0]) seen.lost++; else if (best[1]) seen.late++; else seen.clean++;
  }
  assert.ok(Object.values(seen).every(n => n > 20), JSON.stringify(seen));
});

test("term-sized cases: no rule is broken, and the exact plan is never worse than any simple rule or the heuristic", () => {
  for (const stratum of strata) for (let seed = 1; seed <= 25; seed++) {
    const c = generate(seed, stratum), p = plan(c.term, { limitMs: Infinity }), quick = plan(c.term, { search: false });
    assert.equal(broken(c.term, p), null);
    assert.equal(broken(c.term, quick), null);
    if (!p.proven) continue;
    assert.ok((p.lost.length - quick.lost.length || p.late.length - quick.late.length) <= 0, `${stratum} ${seed}: heuristic`);
    for (const m of [B0, B1, B2, B3, L, C4]) { const o = run(c, m); assert.ok((p.lost.length - o.lost || p.late.length - o.late) <= 0, `${stratum} ${seed}: ${m.name}`); }
    const own = run(c, planner("first plan", { replan: false }));
    assert.deepEqual([own.lost, own.late], [p.lost.length, p.late.length], "carried out as planned, the plan gives what it promised");
  }
});

test("disturbed worlds repeat exactly, and every method keeps the rules in them", () => {
  const kind = { effort: true, absent: 0.15, cancel: 0.1 };
  for (const stratum of strata) for (let seed = 1; seed <= 3; seed++) {
    const c = generate(seed, stratum);
    // run() itself throws on a clash, a class on a day away, or more time than the day has.
    for (const m of [B0, B1, B2, B3, L, C4, planner("planner"), goUnless("go unless")]) assert.deepEqual(run(c, m, world(c, seed, kind)), run(c, m, world(c, seed, kind)));
  }
});

test("by hand: one trip instead of two, a clash, and work that needs the first days", () => {
  const subject = { present: 6, counted: 8, minimum: 75 };
  // Each subject needs 1 or more of its 2 classes left (7.5 of 10): both on the day they share.
  const shared: Term = { trip: 4, hours: [12, 12, 12], subjects: [subject, subject], tasks: [],
    sessions: [{ id: 0, subject: 0, day: 0, start: 18, len: 2 }, { id: 1, subject: 0, day: 1, start: 18, len: 2 }, { id: 2, subject: 1, day: 1, start: 20, len: 2 }, { id: 3, subject: 1, day: 2, start: 18, len: 2 }] };
  const need = plan({ ...shared, subjects: [{ ...subject, present: 7 }, { ...subject, present: 7 }] }, { reserve: false });
  assert.deepEqual([need.attend.sort(), need.days, need.lost.length], [[1, 2], 1, 0]);
  const clash = plan({ trip: 0, hours: [12], subjects: [{ ...subject, counted: 7 }, { ...subject, counted: 7 }].map(s => ({ ...s, present: 5 })), tasks: [],
    sessions: [{ id: 0, subject: 0, day: 0, start: 18, len: 2 }, { id: 1, subject: 1, day: 0, start: 19, len: 2 }] }, { reserve: false });
  assert.deepEqual([clash.lost.length, clash.attend.length], [1, 1]);
  const work = plan({ ...shared, subjects: [{ ...subject, present: 7 }], sessions: shared.sessions.filter(s => s.subject === 0), tasks: [{ id: 9, effort: 12, due: 0 }] }, { reserve: false });
  assert.deepEqual([work.attend, work.keep, work.late], [[1], [9], []]);
  assert.deepEqual(onTime([{ id: 1, effort: 5, due: 0 }, { id: 2, effort: 2, due: 1 }, { id: 3, effort: 3, due: 1 }], [4, 2]).late.map(t => t.id), [1]);
});
