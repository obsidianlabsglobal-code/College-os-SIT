import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { catalog } from "../lib/aura/catalog";
import { adapt } from "../lib/aura/catalog/catalog-b";
import { decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { defineAgent, type AgentTool } from "../lib/aura/agents/types";
import { actionOwners, createAction } from "../lib/improvement";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, owner } from "./aura-agents-support";

// The adapter that runs aura-b's definitions on the shared catalog runtime, exercised with a test-only definition whose
// write is the existing improvement-action service. It is added to the catalog for this file only.
let principal: Scope, admin: Scope;
const owners: AgentTool<Awaited<ReturnType<typeof actionOwners>>> = {
  name: "read_action_owners", domainService: "actionOwners", permission: "Principal", run: ({ scope }) => actionOwners(scope),
};
const definition = defineAgent({
  id: "aura.leadership.adapter-test", registryId: "AGEX-998", area: "leadership", version: 1, label: "Adapter test",
  description: "Test only.", roles: ["principal"], generation: "deterministic",
  input: z.object({ title: z.string().min(1).max(160), due: z.iso.date() }).strict(),
  fields: [{ name: "title", label: "Title", type: "text", required: true, max: 160 }, { name: "due", label: "Due", type: "date", required: true }],
  tools: [owners], maxToolCalls: 1,
  async authorize(scope) { if (scope.role !== "principal") throw new Error("unavailable"); },
  async prepare({ call, query }, input) {
    const people = await call(owners);
    return { summary: `Follow up: ${input.title}`, sections: [{ heading: "Owners", items: people.slice(0, 3).map(p => ({ title: p.label, detail: "Can own", href: `/improvement?${query}` })) }],
      sources: ["Improvement owners"], draft: { title: input.title, body: "Agreed follow-up." } };
  },
  write: {
    action: "create_follow_up", label: "Save as follow-up action", effect: "Creates one open improvement action.", domainService: "createAction",
    async run(scope, input, preview) {
      const ref = await createAction(scope, { title: preview.draft?.title ?? input.title, measure: preview.draft?.body ?? "Follow-up", owner: scope.account, due: input.due });
      return { kind: "improvement_action", ref };
    },
    resultHref: () => "/improvement",
  },
});
const adapted = adapt(definition);
const due = () => new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
const actions = async (title: string) =>
  (await owner.query<{ measure: string }>("SELECT measure FROM improvement_action WHERE institution_id=$1 AND title=$2", [fixtures.institution, title])).rows;

before(async () => { assertLocal(); catalog.push(adapted); [principal, admin] = await Promise.all([actor("principal"), actor("admin")]); });
after(async () => { catalog.splice(catalog.indexOf(adapted), 1); await Promise.all([owner.end(), db.end()]); });

test("an adapted write shows its draft, links without the workspace query, and saves the owner's edits only on confirmation", async () => {
  const title = `Adapter follow-up ${randomUUID().slice(0, 8)}`;
  const id = await runAgent(principal, adapted.key, { title, due: due() });
  const { rows: [run] } = await owner.query("SELECT state,preview,draft FROM aura_agent_run WHERE institution_id=$1 AND id=$2", [principal.institution, id]);
  assert.equal(run.state, "awaiting_confirmation");
  assert.equal(run.draft.label, "Follow-up action");
  assert.equal(run.draft.fields.draftTitle, title);
  assert.equal(run.preview.sections[0].items[0]?.href ?? "/improvement", "/improvement");
  assert.equal(run.preview.sections[0].items[0]?.source ?? "Improvement owners", "Improvement owners");
  assert.deepEqual(await actions(title), []);
  await assert.rejects(decideAgentRun(admin, id, "confirmed"), /unavailable/);
  const saved = await decideAgentRun(principal, id, "confirmed", { draftBody: "Edited by the principal." });
  assert.equal(saved?.href, "/improvement");
  assert.deepEqual(await actions(title), [{ measure: "Edited by the principal." }]);
  assert.equal((await decideAgentRun(principal, id, "confirmed"))?.entity, saved?.entity);
});

test("an adapted write that fails saves nothing and stays waiting; strict inputs and other roles are refused", async () => {
  const title = `Adapter rollback ${randomUUID().slice(0, 8)}`;
  const id = await runAgent(principal, adapted.key, { title, due: "2020-01-01" });
  await assert.rejects(decideAgentRun(principal, id, "confirmed"), /due date/);
  assert.deepEqual(await actions(title), []);
  assert.equal((await owner.query("SELECT state FROM aura_agent_run WHERE institution_id=$1 AND id=$2", [principal.institution, id])).rows[0].state, "awaiting_confirmation");
  assert.equal(await decideAgentRun(principal, id, "cancelled"), null);
  await assert.rejects(runAgent(principal, adapted.key, { title, due: due(), approved: "yes" }), /Unrecognized/);
  await assert.rejects(runAgent(admin, adapted.key, { title, due: due() }), /unavailable/);
});
