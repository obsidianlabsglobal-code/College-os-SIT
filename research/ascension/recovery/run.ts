// npx tsx research/ascension/recovery/run.ts <nominal|disturbed|runtime> <easy|tight|overloaded> [first seed offset for development]
// Writes results/<part>-<stratum>.json: for each method, one row per term [workable, subjects lost, assignments late, days on campus, busiest day].
import { mkdirSync, writeFileSync } from "node:fs";
import { broken } from "./check";
import { generate, strata, type Case, type Stratum } from "./generate";
import { alone, plan, type Plan } from "./planner";
import { B0, B1, B2, B3, C4, goUnless, L, planner, run, world, type Kind, type Method } from "./simulate";

const [, , part, name, dev] = process.argv, stratum = name as Stratum, nth = strata.indexOf(stratum);
if (nth < 0) throw new Error("Which stratum?");
const folder = new URL(dev ? "./dev-results/" : "./results/", import.meta.url);
mkdirSync(folder, { recursive: true });
const save = (value: unknown) => writeFileSync(new URL(`${part}-${stratum}.json`, folder), `${JSON.stringify(value)}\n`);
const cases = (first: number, n: number) => Array.from({ length: n }, (_, i) => generate((dev ? Number(dev) : first) + nth * n + i, stratum));
const row = (c: Case, m: Method, kind?: Kind) => { const o = run(c, m, kind && world(c, c.seed, kind)); return [Number(o.workable), o.lost, o.late, o.days, o.peak]; };
const once = { replan: false };

if (part === "nominal") {
  const terms = cases(10_001, dev ? 60 : 300), plans: Plan[] = [];
  const methods: Record<string, Method> = { B0, B1, B2, B3, L, C1R: planner("C1R", once, p => plans.push(p)), C1: planner("C1", { ...once, reserve: false }), C2R: planner("C2R", { ...once, search: false }),
    C3: goUnless("C3"), C4, "no travel": planner("blind to travel", { ...once, blind: "travel" }), "no work": planner("blind to work", { ...once, blind: "work" }),
    "no clashes": planner("blind to clashes", { ...once, blind: "clashes" }) };
  const rows = Object.fromEntries(Object.entries(methods).map(([key, m]) => [key, terms.map(c => row(c, m))]));
  // The same terms with one part of the problem taken away (first 100 of each stratum).
  const without = { travel: (c: Case) => ({ ...c, term: { ...c.term, trip: 0 } }), work: (c: Case) => ({ ...c, term: { ...c.term, tasks: [] } }),
    clashes: (c: Case) => ({ ...c, term: { ...c.term, sessions: c.term.sessions.map(s => ({ ...s, start: s.id * 100 })) } }) };
  const worlds = Object.fromEntries(Object.entries(without).map(([key, change]) => [key, Object.fromEntries([["B3", B3], ["L", L], ["C1R", planner("C1R", once)]]
    .map(([k, m]) => [k as string, terms.slice(0, 100).map(c => row(change(c), m as Method))]))]));
  save({ seeds: [terms[0].seed, terms.at(-1)!.seed], rows, worlds, plans: { total: plans.length, proven: plans.filter(p => p.proven).length, reserve: plans.filter(p => p.reserve).length,
    broken: terms.map((c, i) => broken(c.term, plans[i])).filter(Boolean) },
    shape: { subjects: mean(terms.map(c => c.term.subjects.length)), days: mean(terms.map(c => c.term.hours.length)), classes: mean(terms.map(c => c.term.sessions.length)), assignments: mean(terms.map(c => c.term.tasks.length)),
      workHours: mean(terms.map(c => c.term.tasks.reduce((a, t) => a + t.effort, 0) / 2)), reachable: mean(terms.map(c => alone(c.term).need.filter(n => n !== null).length)) } });
} else if (part === "disturbed") {
  const terms = cases(20_001, dev ? 30 : 100), kinds: Record<string, Kind> = { effort: { effort: true }, "absent 10%": { absent: 0.1 }, "absent 20%": { absent: 0.2 }, "cancelled 10%": { cancel: 0.1 },
    combined: { effort: true, absent: 0.15, cancel: 0.1 } };
  const methods: Record<string, Method> = { B0, B1, B2, B3, L, C1R: planner("C1R"), "C1R first plan": planner("C1R first plan", once), C1: planner("C1", { reserve: false }), C2R: planner("C2R", { search: false }), C3: goUnless("C3"), C4 };
  save({ seeds: [terms[0].seed, terms.at(-1)!.seed], kinds: Object.fromEntries(Object.entries(kinds).map(([k, kind]) => [k, Object.fromEntries(Object.entries(methods).map(([key, m]) => [key, terms.map(c => row(c, m, kind))]))])) });
} else if (part === "runtime") {
  for (let i = 1; i <= 30; i++) plan(generate(i, stratum).term);  // warm up on development terms
  const terms = cases(10_001, 300), ms: Record<string, number[]> = { C1R: [], C2R: [], C3: [] };
  let proven = 0;
  const morning = goUnless("C3", {}, t => ms.C3.push(t));
  for (const c of terms) {
    const p = plan(c.term); ms.C1R.push(p.ms); if (p.proven) proven++;
    ms.C2R.push(plan(c.term, { search: false }).ms);
  }
  for (const c of terms.slice(0, 40)) run(c, morning);
  save({ proven, ms: Object.fromEntries(Object.entries(ms).map(([k, list]) => { list.sort((a, b) => a - b); return [k, { n: list.length, p50: pick(list, 0.5), p95: pick(list, 0.95), max: pick(list, 1) }]; })) });
} else throw new Error("nominal, disturbed or runtime?");

function mean(list: number[]) { return Math.round(100 * list.reduce((a, b) => a + b, 0) / list.length) / 100; }
function pick(list: number[], p: number) { return Math.round(100 * list[Math.max(0, Math.ceil(p * list.length) - 1)]) / 100; }
