import { z } from "zod";
import { WorkflowError } from "../../assignments";
import { joinTransaction, transaction } from "../../db";
import type { Scope } from "../../scope";
import { catalogAgents } from "../agents";
import type { AgentPreview as SourcePreview, CatalogAgent as SourceAgent, DraftWriter, PrepareContext } from "../agents/types";
import type { AgentContext, AgentDraft, AgentField, AgentItem, AgentPreview, AgentSection, CatalogAgent, FieldOption } from "./types";

// Adapts aura-b's agent definitions (lib/aura/agents: leadership, administration, community, campus) to the shared
// catalog runtime, so every catalog agent uses one run table, one tool log, one admission limit and one set of
// screens. The adapter adds no authority: it runs each definition's own authorize check before any read and again
// before a confirmed write, calls only the tools the definition declares, and saves only through its domain service.

const areas = { leadership: "leadership", administration: "office", community: "community", campus: "campus" } as const;
const modelMessage = "Wording needs an approved AI model, which is not set up for this college. The facts below are ready to use.";
const keyOf = (agent: SourceAgent) => agent.id.split(".").at(-1)!;
const raw = z.record(z.string().max(60), z.union([z.string().max(8000), z.number(), z.boolean()]));

// Test observability only: the last source preview and saved record kind per agent, read by tests/aura-agents-support.ts.
export const catalogBProbe = { previews: new Map<string, SourcePreview>(), outcomes: new Map<string, string>() };

class ModelUnavailable extends Error {}

/** Links in the shared screens get the workspace query added by the page, so it is removed here. */
function relink(href: string | undefined, query: string) {
  if (!href) return undefined;
  const [path, hash] = href.split("#");
  const [base, search = ""] = path.split("?");
  const params = new URLSearchParams(search);
  for (const name of new URLSearchParams(query).keys()) params.delete(name);
  const rest = params.toString();
  return `${base}${rest ? `?${rest}` : ""}${hash ? `#${hash}` : ""}`;
}

function chunks(text: string, size = 590) {
  const parts: string[] = [];
  for (const paragraph of text.split(/\n{2,}/).map(part => part.trim()).filter(Boolean)) {
    for (let start = 0; start < paragraph.length; start += size) parts.push(paragraph.slice(start, start + size));
  }
  return parts.slice(0, 40);
}

function convert(agent: SourceAgent, preview: SourcePreview, query: string): Omit<AgentPreview, "draft"> {
  const source = preview.sources.join(", ").slice(0, 200) || "NEXUS records";
  const sections: AgentSection[] = preview.sections.map(section => ({
    heading: section.heading, empty: section.empty,
    items: section.items.map((item): AgentItem => ({ title: item.title, detail: item.detail, href: relink(item.href, query), source })),
  }));
  // Text a read-only agent prepares (a letter, a handover note) is shown as its own section, one paragraph per item.
  if (preview.draft && !agent.write) sections.push({ heading: preview.draft.title.slice(0, 120),
    items: chunks(preview.draft.body).map((text, index) => ({ title: index ? "Continued" : "Prepared text", detail: text, source: "Prepared by AURA from the records above" })) });
  if (preview.assumptions?.length) sections.push({ heading: "Assumptions",
    items: preview.assumptions.map(text => ({ title: text, detail: "Check before relying on this preview.", source: "Your inputs and AURA's stated assumptions" })) });
  return { summary: preview.summary, sections: sections.slice(0, 8), ...(preview.modelNeeded ? { needsModel: preview.modelNeeded } : {}) };
}

function inputFields(agent: SourceAgent, input: Record<string, string | number | boolean>) {
  return Object.fromEntries(agent.fields.filter(field => input[field.name] !== undefined).map(field => [field.name, input[field.name]]));
}

function draftOf(agent: SourceAgent, input: Record<string, string | number | boolean>, preview: SourcePreview): AgentDraft {
  const write = agent.write!;
  const noun = write.label.replace(/^(save|send|submit|create|record|prepare|add|open|start|keep)\s+(it\s+)?(as\s+)?(a\s+|an\s+|the\s+)?/i, "").replace(/^draft\s+/i, "");
  const labels = Object.fromEntries(agent.fields.map(field => [field.name, field.label]));
  return {
    label: noun.charAt(0).toUpperCase() + noun.slice(1), target: write.effect.replace(/\.\s*$/, ""),
    fields: { ...inputFields(agent, input), ...(preview.draft ? { draftTitle: preview.draft.title, draftBody: preview.draft.body } : {}) },
    fieldLabels: { ...labels, draftTitle: "Title", draftBody: "Text" },
    // The save step receives the preview the owner confirmed, as the definition's write expects.
    hidden: { preview: JSON.stringify({ ...preview, draft: undefined }) },
  };
}

function writerFor(context: AgentContext, used: { text: string; citations: string[] }[]): DraftWriter {
  return {
    id: "catalog-model",
    async write({ purpose, facts, maxCharacters }) {
      const materials = facts.slice(0, 12).map((text, index) => ({ id: `Fact ${index + 1}`, title: text.slice(0, 80), text }));
      const generated = await context.generate({ instruction: purpose, materials, maxWords: Math.max(20, Math.floor(maxCharacters / 7)) });
      if (!generated) throw new ModelUnavailable();
      used.push(generated);
      return generated.text.slice(0, maxCharacters);
    },
  };
}

export function adapt(agent: SourceAgent): CatalogAgent {
  const fieldNames = new Set(agent.fields.map(field => field.name));
  const dynamic = agent.fields.filter(field => typeof field.options === "function");
  const fields: AgentField[] = agent.fields.map(field => ({
    name: field.name, label: field.label, required: field.required, max: field.max,
    kind: field.type === "datetime" ? "text" : field.type,
    help: field.hint ?? (field.type === "datetime" ? "Date and time, like 2026-12-05T10:00" : field.placeholder),
    ...(Array.isArray(field.options) ? { options: field.options } : typeof field.options === "function" ? { optionsFrom: field.name } : {}),
  }));
  return {
    id: agent.registryId, key: keyOf(agent), area: areas[agent.area], version: agent.version, roles: agent.roles,
    label: agent.label, purpose: agent.description, mode: agent.generation === "needs_model" ? "model" : "deterministic",
    tools: agent.tools.map(tool => ({ name: tool.name, domainService: tool.domainService, permission: tool.permission })),
    maxToolCalls: agent.maxToolCalls, fields,
    // The shared runtime stores what the person typed; the definition's own strict schema is applied in plan and commit.
    input: raw.refine(value => Object.keys(value).every(name => fieldNames.has(name)), { message: "Unrecognized field." }),
    ...(dynamic.length ? { options: async (scope: Scope) => Object.fromEntries(await Promise.all(dynamic.map(async field =>
      [field.name, await (field.options as (scope: Scope) => Promise<FieldOption[]>)(scope)] as const))) } : {}),
    async plan(context, typed) {
      const input = agent.input.parse(typed);
      await agent.authorize?.(context.scope, input);
      const query = new URLSearchParams({ institution: context.scope.institution, role: context.scope.role }).toString();
      // Tool results are kept for this run so a retry without a model does not read or log anything twice.
      // Calls run one after another, so the tool log keeps the order the agent made them in.
      const results = new Map<string, Promise<unknown>>();
      let queue: Promise<unknown> = Promise.resolve();
      const call: PrepareContext["call"] = (tool, args) => {
        if (!agent.tools.includes(tool)) throw new WorkflowError("This AURA agent is unavailable in this workspace.");
        const key = `${tool.name}:${JSON.stringify(args ?? null)}`;
        if (!results.has(key)) {
          const next = queue.catch(() => undefined).then(() => context.call(tool.name, () => tool.run({ scope: context.scope, query }, args), tool.count));
          queue = next;
          results.set(key, next);
        }
        return results.get(key) as Promise<never>;
      };
      const used: { text: string; citations: string[] }[] = [];
      let preview: SourcePreview;
      try {
        preview = await agent.prepare({ scope: context.scope, query, call, now: new Date(),
          writer: agent.generation === "needs_model" ? writerFor(context, used) : undefined }, input);
      } catch (error) {
        if (!(error instanceof ModelUnavailable)) throw error;
        used.length = 0;
        preview = await agent.prepare({ scope: context.scope, query, call, now: new Date() }, input);
        if (!preview.modelNeeded) preview = { ...preview, modelNeeded: modelMessage };
      }
      catalogBProbe.previews.set(agent.id, preview);
      const converted = convert(agent, preview, query);
      const generated = used.length ? { text: used.map(item => item.text).join("\n\n").slice(0, 4000), citations: [...new Set(used.flatMap(item => item.citations))].slice(0, 10) } : undefined;
      return { ...converted, ...(generated ? { generated } : {}), ...(agent.write ? { draft: draftOf(agent, typed as Record<string, string | number | boolean>, preview) } : {}) };
    },
    ...(agent.write ? {
      async commit(scope: Scope, draft: AgentDraft) {
        const write = agent.write!;
        const typed = Object.fromEntries(Object.entries(draft.fields).filter(([name, value]) => fieldNames.has(name) && value !== null && value !== ""));
        const input = agent.input.parse(typed);
        await agent.authorize?.(scope, input);
        const title = typeof draft.fields.draftTitle === "string" ? draft.fields.draftTitle : null;
        const body = typeof draft.fields.draftBody === "string" ? draft.fields.draftBody : null;
        const shown = JSON.parse(draft.hidden?.preview ?? "{}") as Partial<SourcePreview>;
        const preview: SourcePreview = { summary: shown.summary ?? "", sections: shown.sections ?? [], sources: shown.sources ?? [],
          ...(shown.assumptions ? { assumptions: shown.assumptions } : {}),
          ...(title !== null && body !== null ? { draft: { title: title.trim(), body: body.trim() } } : {}) };
        const saved = await transaction(client => joinTransaction(client, () => write.run(scope, input, preview, client)));
        catalogBProbe.outcomes.set(agent.id, saved.kind);
        return { entity: saved.ref, href: write.resultHref?.(saved.ref, input) ?? `/aura/agents/${keyOf(agent)}`, message: `${draft.label} saved. Nothing else was sent or decided.` };
      },
    } : {}),
  };
}

export const catalogBAgents: CatalogAgent[] = catalogAgents.map(adapt);
/** The shared catalog's key for one of aura-b's definitions, e.g. "institutional-operations". */
export const catalogBKey = keyOf;
