// covers: ID-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { cases, openCase } from "../lib/cases";
import { createRequest, requests } from "../lib/connected";
import { selectedItem } from "../lib/queue-detail";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

// ID-015 queue/detail (server side): the item chosen in the address (?item=<id>) renders only from the rows the domain
// service returns for this person, so another person's item renders nothing. The laptop layout is checked in
// tests/queue-detail.e2e.ts.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const made: string[] = [];
before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role: role as Scope["role"], institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
});
after(async () => {
  await owner.query("DELETE FROM notification WHERE entity_id=ANY($1)", [made]);
  await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [made]);
  await owner.query("DELETE FROM case_note WHERE case_id=ANY($1)", [made]);
  await owner.query("DELETE FROM case_record WHERE id=ANY($1)", [made]);
  await owner.query("DELETE FROM service_request WHERE id=ANY($1)", [made]);
  await Promise.all([db.end(), owner.end()]);
});

test("a chosen case renders for its student and the office, and nothing for another student or college", async () => {
  const student = as.get("student")!, title = `Fictional queue grievance ${randomUUID().slice(0, 6)}`;
  const id = await openCase(student, { kind: "grievance", title, body: "Fictional details." });
  made.push(id);
  assert.equal(selectedItem(await cases(student, "grievance"), id)?.title, title);
  assert.equal(selectedItem(await cases(as.get("admin")!, "grievance"), id)?.title, title);
  assert.equal(selectedItem(await cases(as.get("outsider")!, "grievance"), id), null, "another student's case renders nothing");
  assert.equal(selectedItem(await cases(as.get("tenant")!, "grievance"), id), null, "another college renders nothing");
  assert.equal(selectedItem(await cases(student, "grievance"), "not-a-case"), null);
  assert.equal(selectedItem(await cases(student, "grievance"), ["array"]), null);
});

test("a chosen service request renders for its student and the office, and nothing for another student", async () => {
  const student = as.get("student")!;
  const id = await createRequest(student, `Fictional queue letter ${randomUUID().slice(0, 6)}`);
  made.push(id);
  assert.equal(selectedItem(await requests(student), id)?.id, id);
  assert.equal(selectedItem(await requests(as.get("admin")!, "all"), id)?.id, id);
  assert.equal(selectedItem(await requests(as.get("outsider")!), id), null, "another student's request renders nothing");
  assert.equal(selectedItem(await requests(as.get("faculty")!), id), null);
  assert.equal(selectedItem(await requests({ ...as.get("tenant")!, role: "admin" }, "all"), id), null, "a claimed role elsewhere renders nothing");
});
