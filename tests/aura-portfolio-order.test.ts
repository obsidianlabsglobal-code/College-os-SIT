// covers: AGST-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { inSavedOrder, orderPortfolio, portfolioCandidates, setPortfolioItem } from "../lib/student-life";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional certificates only, removed in after().
const i = f.institution, tag = randomUUID().slice(0, 8);
const certs = { results: randomUUID(), bonafide: randomUUID(), attendance: randomUUID() };
let student: Scope, outsider: Scope, faculty: Scope, admin: Scope;
const key = (id: string) => `certificate:${id}`;
const savedTitles = async () => inSavedOrder(await portfolioCandidates(student)).map(e => e.title);

before(async () => {
  [student, outsider, faculty, admin] = await Promise.all([actor("student", "student"), actor("outsider", "student"), actor("faculty", "faculty"), actor("admin", "admin")]);
  await owner.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND student_id=$2", [i, student.account]);
  for (const [kind, id] of Object.entries(certs)) {
    await owner.query(`INSERT INTO certificate (institution_id,id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
      VALUES ($1,$2,$3,$4,'Fictional certificate','[]','issued',$5,$5,now(),$6)`, [i, id, student.account, kind, admin.account, `PO-${tag}-${kind.slice(0, 3)}`]);
    await setPortfolioItem(student, { source: "certificate", id, include: true });
  }
});

after(async () => {
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [i, Object.values(certs)]);
  await owner.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND source_id=ANY($2)", [i, Object.values(certs)]);
  await owner.query("DELETE FROM certificate WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(certs)]);
  await clearRuns([student, outsider]);
  await owner.end(); await db.end();
});

test("the portfolio agent proposes an order and saves it only after the student confirms", async () => {
  assert.deepEqual(await savedTitles(), ["Certificate: results", "Certificate: bonafide", "Certificate: attendance"], "unordered entries follow the order they were added");
  await clearRuns([student]);
  const id = await runAgent(student, "personal-portfolio", { order: "title" });
  const run = await agentRun(student, id);
  assert.equal(run?.state, "awaiting_confirmation");
  assert.deepEqual(run?.preview?.sections[0].items.map(item => item.title), ["1. Certificate: attendance", "2. Certificate: bonafide", "3. Certificate: results"]);
  assert.equal(run?.draft?.fields.order, [certs.attendance, certs.bonafide, certs.results].map(key).join(","));
  assert.deepEqual(await savedTitles(), ["Certificate: results", "Certificate: bonafide", "Certificate: attendance"], "nothing is saved before confirmation");
  await assert.rejects(() => decideAgentRun(outsider, id, "confirmed"), /unavailable|out of date|can do this/);
  await assert.rejects(() => decideAgentRun(student, id, "confirmed", { order: key(certs.results) }), /own fields/);
  assert.deepEqual(await decideAgentRun(student, id, "confirmed"), { entity: certs.attendance, href: "/profile", message: "Portfolio order saved." });
  assert.deepEqual(await savedTitles(), ["Certificate: attendance", "Certificate: bonafide", "Certificate: results"]);
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='portfolio.ordered'", [i, certs.attendance]);
  assert.equal(rows.length, 1);

  const same = await agentRun(student, await runAgent(student, "personal-portfolio", { order: "title" }));
  assert.equal(same?.state, "answered");
  assert.match(same!.preview!.summary, /already in this order/);
  const both = await agentRun(student, await runAgent(student, "personal-portfolio", { order: "kind", add: key(certs.results) }));
  assert.match(both!.preview!.summary, /not both/);
  assert.equal(both?.draft, null);
});

test("a stale order, another student or another role cannot change the saved order", async () => {
  const current = [certs.attendance, certs.bonafide, certs.results].map(key);
  await assert.rejects(() => orderPortfolio(faculty, { order: current }), /unavailable|out of date|can do this/);
  await assert.rejects(() => orderPortfolio(outsider, { order: current }), /changed/);
  await assert.rejects(() => orderPortfolio({ ...student, institution: f.otherInstitution }, { order: current }), /unavailable|out of date|can do this/);
  await assert.rejects(() => orderPortfolio(student, { order: current.slice(0, 2) }), /changed/);
  await assert.rejects(() => orderPortfolio(student, { order: [current[0], current[0], current[1]] }), /changed/);
  await assert.rejects(() => orderPortfolio(student, { order: ["grade:x"] }));
  assert.deepEqual(await savedTitles(), ["Certificate: attendance", "Certificate: bonafide", "Certificate: results"], "refusals leave the order as it was");

  // A draft prepared before the portfolio changed is refused on confirmation and stays waiting.
  await clearRuns([student]);
  await orderPortfolio(student, { order: [current[2], current[1], current[0]] });
  const stale = await runAgent(student, "personal-portfolio", { order: "title" });
  await setPortfolioItem(student, { source: "certificate", id: certs.bonafide, include: false });
  await assert.rejects(() => decideAgentRun(student, stale, "confirmed"), /changed/);
  assert.equal((await agentRun(student, stale))?.state, "awaiting_confirmation");
  await decideAgentRun(student, stale, "cancelled");
  await setPortfolioItem(student, { source: "certificate", id: certs.bonafide, include: true });
  // A newly added entry goes to the end of the saved order.
  assert.deepEqual(await savedTitles(), ["Certificate: results", "Certificate: attendance", "Certificate: bonafide"]);
});
