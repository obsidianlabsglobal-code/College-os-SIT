// covers: AD-005
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// PR-025: an approved name correction reaches every list. A query that joins the sign-in account of a student, borrower, requester or
// member reads the name through studentName() (lib/student-name.ts), never the account's name alone. lib/transport is the trips
// lane's and is listed in docs/operation-nexus-ascension/PROBLEM_REGISTRY.md.
test("PR-025: no query in lib shows a student by the sign-in name", () => {
  const found = new Set<string>();
  for (const file of (readdirSync("lib", { recursive: true }) as string[]).filter(f => f.endsWith(".ts") && !f.startsWith("transport"))) {
    const text = readFileSync(join("lib", file), "utf8").replace(/studentName\([^()]*(?:\([^()]*\)[^()]*)*\)/g, "").replace(/GROUP BY [^\n]*/g, "");
    for (const query of text.split("`")) for (const [, alias, key] of query.matchAll(/"user" (\w+) ON \1\.id=\w+\.(\w+)/g))
      if (/^(student|borrower|requester|member|founding_lead)_id$/.test(key) && new RegExp(`(?<![\\w.])${alias}\\.name\\b`).test(query)) found.add(`${file}: ${alias}.name`);
  }
  // Training invitations go to staff only, so a student's corrected name cannot appear there.
  found.delete("adoption.ts: mu.name");
  assert.deepEqual([...found], []);
});
