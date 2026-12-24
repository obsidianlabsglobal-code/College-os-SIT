// npx tsx research/ascension/recovery/analyse.ts [dev]: reads results/*.json, prints the tables and writes results/summary.json.
import { readFileSync, writeFileSync } from "node:fs";
import { seeded, strata } from "./generate";

type Rows = Record<string, number[][]>;
const folder = new URL(process.argv[2] ? "./dev-results/" : "./results/", import.meta.url), read = (name: string) => JSON.parse(readFileSync(new URL(name, folder), "utf8"));
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length, r = (x: number) => Math.round(100 * x) / 100;
/** Percentile bootstrap of a mean over terms, resampled within each stratum: [estimate, 95% low, high, 98.3% low, high]. */
function interval(groups: number[][], times = 10_000) {
  const next = seeded(777), n = groups.reduce((a, g) => a + g.length, 0), means = new Float64Array(times);
  for (let b = 0; b < times; b++) { let sum = 0; for (const g of groups) for (let i = 0; i < g.length; i++) sum += g[Math.floor(next() * g.length)]; means[b] = sum / n; }
  means.sort();
  const at = (p: number) => means[Math.min(times - 1, Math.floor(p * times))];
  return [groups.flat().reduce((a, b) => a + b, 0) / n, at(0.025), at(0.975), at(0.0085), at(0.9915)].map(r);
}
/** `field` 0 workable (points), 1 subjects lost, 2 assignments late, 3 days, 4 busiest day. */
const column = (by: Rows[], method: string, field: number) => by.map(rows => rows[method].map(x => x[field] * (field ? 1 : 100)));
const minus = (by: Rows[], a: string, b: string, field: number) => interval(by.map(rows => rows[a].map((x, i) => (x[field] - rows[b][i][field]) * (field ? 1 : 100))));
const table = (by: Rows[]) => Object.fromEntries(Object.keys(by[0]).map(m => [m, { workable: interval(column(by, m, 0)).slice(0, 3), byStratum: column(by, m, 0).map(g => r(mean(g))), lost: r(mean(column(by, m, 1).flat())), late: r(mean(column(by, m, 2).flat())),
  days: r(mean(column(by, m, 3).flat())), busiest: r(mean(column(by, m, 4).flat()) / 2) }]));
const baselines = ["B0", "B1", "B2", "B3", "L"];
const compare = (by: Rows[], method: string) => {
  const rate = (m: string) => mean(column(by, m, 0).flat()), best = baselines.reduce((a, b) => rate(b) > rate(a) ? b : a);
  const pairs = by.flatMap(rows => rows[method].map((x, i) => x[0] - Math.max(...baselines.map(b => rows[b][i][0]))));
  return { best, againstB3: minus(by, method, "B3", 0), byStratum: by.map(rows => minus([rows], method, "B3", 0).slice(0, 3)), againstBest: minus(by, method, best, 0), moreSubjectsLostThanB3: minus(by, method, "B3", 1),
    moreLateThanB3: minus(by, method, "B3", 2), onlyABaselineWorked: pairs.filter(x => x < 0).length, onlyItWorked: pairs.filter(x => x > 0).length,
    lostMoreThanB3: by.reduce((n, rows) => n + rows[method].filter((x, i) => x[1] > rows.B3[i][1]).length, 0), lostFewerThanB3: by.reduce((n, rows) => n + rows[method].filter((x, i) => x[1] < rows.B3[i][1]).length, 0) };
};
const nominal = strata.map(s => read(`nominal-${s}.json`)), disturbed = strata.map(s => read(`disturbed-${s}.json`)), runtime = Object.fromEntries(strata.map(s => [s, read(`runtime-${s}.json`)]));
const calm: Rows[] = nominal.map(x => x.rows), candidates = ["C1R", "C1", "C2R", "C3", "C4"];
const summary = {
  note: "workable: percent; [estimate, 95% low, 95% high, 98.3% low, 98.3% high]; order of strata: easy, tight, overloaded",
  shape: nominal.map(x => x.shape), plans: nominal.map(x => x.plans),
  nominal: { table: table(calm), compare: Object.fromEntries(candidates.map(m => [m, compare(calm, m)])), blind: Object.fromEntries(["no travel", "no work", "no clashes"].map(m => [m, minus(calm, m, "C1R", 0)])) },
  without: Object.fromEntries(Object.keys(nominal[0].worlds).map(k => { const by: Rows[] = nominal.map(x => x.worlds[k]); return [k, { table: table(by), againstB3: minus(by, "C1R", "B3", 0), againstL: minus(by, "C1R", "L", 0), lostAgainstB3: minus(by, "C1R", "B3", 1) }]; })),
  disturbed: Object.fromEntries(Object.keys(disturbed[0].kinds).map(k => { const by: Rows[] = disturbed.map(x => x.kinds[k]); return [k, { table: table(by), compare: Object.fromEntries([...candidates, "C1R first plan"].map(m => [m, compare(by, m)])) }]; })),
  runtime };
const verdict = (m: string) => {
  const a = summary.nominal.compare[m], b = summary.disturbed.combined.compare[m], times = strata.map(s => runtime[s].ms[m]);
  const parts = { gain: a.againstB3[0] >= 10 && a.againstB3[3] >= 5, beatsBest: a.againstBest[0] >= 5 && a.againstBest[3] > 0, survives: b.againstBest[3] > 0, safe: b.moreSubjectsLostThanB3[4] <= 0.05,
    fast: !!times[0] && times.every(t => t.p95 <= 250 && t.max <= 2000) };
  return { ...parts, verdict: !parts.gain ? "stop" : Object.values(parts).every(Boolean) ? "adopt" : "revise" };
};
const out = { ...summary, verdict: { C1R: verdict("C1R"), C3: verdict("C3") } };
writeFileSync(new URL("summary.json", folder), `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify(out, null, 1).replace(/\[\s+([^\[\]]*?)\s+\]/g, (_, x: string) => `[${x.replace(/\s+/g, " ")}]`));
