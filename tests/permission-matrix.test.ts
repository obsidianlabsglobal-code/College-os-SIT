// covers: Design Bible row 5 (permission matrix)
import "../scripts/environment";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { matrixRoles, permissions } from "../lib/permission-matrix";

// Each matrix row that names a page must agree with that page's own role gate, so the matrix cannot drift from the code.
// Gates take one of three shapes: `current.role !== "x"` (with `&&`), `!["x","y"].includes(current.role)`, or `current.role === "x"`.
function gateRoles(file: string) {
  const line = readFileSync(file, "utf8").split("\n").find(text => text.includes("notFound()") && text.includes("current.role"));
  assert.ok(line, `${file} has a role gate`);
  const named = [...line.matchAll(/"([a-z]+)"/g)].map(match => match[1]);
  return line.includes("current.role ===") ? matrixRoles.filter(role => !named.includes(role)) : matrixRoles.filter(role => named.includes(role));
}

test("page-gated permissions match each page's own role gate", () => {
  const paged = permissions.filter(row => row.source.startsWith("app/"));
  assert.ok(paged.length >= 15);
  for (const row of paged) assert.deepEqual([...row.roles].sort(), [...gateRoles(row.source)].sort(), `${row.label} (${row.source})`);
});

test("every permission names at least one real role and no role twice", () => {
  for (const row of permissions) {
    assert.ok(row.roles.length > 0, row.label);
    assert.ok(row.roles.every(role => matrixRoles.includes(role)), row.label);
    assert.equal(new Set(row.roles).size, row.roles.length, row.label);
  }
  assert.deepEqual(permissions.find(row => row.label === "Keep, revise or stop an innovation idea")?.roles, ["principal", "admin"]);
});
