import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { test } from "node:test";

// CI runs its tests in parts, side by side (.github/workflows/ci.yml). A part that is missing or numbered wrongly would leave tests out without a word.
const ci = readFileSync(".github/workflows/ci.yml", "utf8");
const listed = /^\s+part: \[([^\]]+)\]/m.exec(ci)![1].split(",").map(p => p.trim());
const runs = [...ci.matchAll(/\{ part: ([^,}]+), browser: true, run: '([^']+)' \}/g)].map(m => ({ part: m[1], run: m[2] }));

test("every part is listed once and says what it runs", () => {
  const described = [...ci.matchAll(/- (?:\{ )?part: ([a-z0-9 ]+)/g)].map(m => m[1].trim());
  assert.deepEqual([...described].sort(), [...listed].sort());
  assert.equal(new Set(listed).size, listed.length);
  assert.match(ci, /part: node\n\s+run: npm test\n/);
  assert.match(ci, /npm audit --audit-level=high && npm run lint && npm run typecheck/);
});

test("the numbered parts of one command are all there, so together they hold every browser test", () => {
  const groups = new Map<string, string[]>();
  for (const { run } of runs) { const [, command, shard] = /^(.*) --shard=(\d+\/\d+)$/.exec(run)!; groups.set(command, [...groups.get(command) ?? [], shard]); }
  assert.equal(groups.size, 2);
  for (const [command, shards] of groups) assert.deepEqual(shards, shards.map((_, n) => `${n + 1}/${shards.length}`), command);
  // What the first command leaves out is what the second one runs, and nothing else.
  const [rest, pages] = [...groups.keys()], left = /--grep-invert "([^"]+)"/.exec(rest)![1].split("|").map(x => x.replace("\\.e2e", "")), taken = /-- (.*?) --reporter/.exec(pages)![1].split(" ");
  assert.deepEqual(left, taken);
  for (const name of left) assert.ok(existsSync(`tests/${name}.e2e.ts`), name);
  assert.deepEqual(globSync("tests/*.e2e.ts").filter(file => left.some(name => file.includes(name))).length, left.length, "no other file has such a name");
  assert.doesNotMatch(ci, /continue-on-error|--pass-with-no-tests|--grep /);
});

test("the browser tests that need the bus settings run with them", () => {
  const given = [...ci.matchAll(/npx playwright test (transport-[^\n]*?) --reporter/g)].flatMap(m => m[1].split(" "));
  const need = globSync("tests/*.e2e.ts").filter(file => /test\.skip\([^)]*NEXUS_TRANSPORT_LOCAL_TEST/.test(readFileSync(file, "utf8")));
  assert.ok(need.length > 5);
  assert.deepEqual(need.filter(file => !given.some(name => file.includes(name))), []);
});
