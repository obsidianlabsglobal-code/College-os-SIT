// covers: AGEX-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, auditCount, owner, previewText, run } from "./aura-agents-support";

let principal: Scope, admin: Scope, faculty: Scope;
before(async () => {
  assertLocal();
  [principal, admin, faculty] = await Promise.all([actor("principal"), actor("admin"), actor("faculty")]);
});
after(async () => { await Promise.all([owner.end(), db.end()]); });

test("AGEX-005 lists unresolved requests, repairs and overdue actions for the principal only, with recorded tools", async () => {
  const answer = await run(principal, "aura.leadership.institutional-operations");
  assert.equal(answer.state, "answered");
  assert.equal(answer.mode, "deterministic");
  assert.deepEqual(answer.tools, ["read_service_queue", "read_estate_repairs", "read_improvement_actions"]);
  assert.match(answer.preview.summary, /unresolved item/);
  assert.deepEqual(answer.preview.sources, ["Service requests", "Estate repair cases", "Improvement actions"]);
  assert.doesNotMatch(previewText(answer.preview), /AGEX|aura\.|_id/);
  assert.equal(await auditCount(principal, answer.id, "aura.agent_answer_prepared"), 1);
  await assert.rejects(run(admin, "aura.leadership.institutional-operations"), /unavailable/);
  await assert.rejects(run(faculty, "aura.leadership.institutional-operations"), /unavailable/);
  await assert.rejects(run({ ...principal, institution: fixtures.otherInstitution }, "aura.leadership.institutional-operations"), /unavailable/);
  await assert.rejects(run(principal, "aura.leadership.institutional-operations", { role: "admin" }), /Unrecognized/);
});
