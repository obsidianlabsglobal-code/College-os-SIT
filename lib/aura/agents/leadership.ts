import { WorkflowError } from "../../assignments";
import { improvementActions } from "../../improvement";
import { campusOperations, operationsReport } from "../../reporting";
import { z } from "zod";
import { defineAgent, formatDate, plural, type AgentTool, type CatalogAgent, type PreviewItem } from "./types";

// AURA catalog · leadership (AGEX). Principal-facing agents over records leadership may already read.

const operations: AgentTool<Awaited<ReturnType<typeof operationsReport>>> = {
  name: "read_service_queue", domainService: "operationsReport", permission: "Principal or office membership",
  run: ({ scope }) => operationsReport(scope), count: row => (row ? 1 : 0),
};
const estate: AgentTool<Awaited<ReturnType<typeof campusOperations>>> = {
  name: "read_estate_repairs", domainService: "campusOperations", permission: "Principal or office membership",
  run: ({ scope }) => campusOperations(scope), count: row => row?.critical.length ?? 0,
};
const actions: AgentTool<Awaited<ReturnType<typeof improvementActions>>> = {
  name: "read_improvement_actions", domainService: "improvementActions", permission: "Creator, owner or principal",
  run: ({ scope }) => improvementActions(scope),
};

/** AGEX-005: unresolved institutional issues, oldest and most repeated first, each linked to where it is handled. */
export const institutionalOperations = defineAgent({
  id: "aura.leadership.institutional-operations", registryId: "AGEX-005", area: "leadership", version: 1,
  label: "Unresolved issues", description: "Find what is still open across service requests, estate repairs and improvement actions, oldest first.",
  roles: ["principal"], generation: "deterministic",
  input: z.object({}).strict(), fields: [], tools: [operations, estate, actions], maxToolCalls: 3,
  async prepare({ call, query }) {
    const [queue, repairs, plan] = await Promise.all([call(operations), call(estate), call(actions)]);
    if (!queue || !repairs) throw new WorkflowError("These records are unavailable in this workspace.");
    const overdue = plan.filter(action => action.overdue);
    const queueItems: PreviewItem[] = [
      { title: "Open service requests", detail: `${queue.open} open, ${queue.unassigned} with nobody assigned${queue.oldest_open_hours !== null ? `, oldest waiting ${Math.round(queue.oldest_open_hours / 24)} days` : ""}`,
        href: `/requests?${query}`, tone: queue.unassigned ? "attention" : "ok" },
    ];
    if (queue.reopened_30d) queueItems.push({ title: "Cases reopened in 30 days", detail: plural(queue.reopened_30d, "case"), href: `/cases?${query}`, tone: "attention" });
    return {
      summary: `${plural(queue.open + repairs.open + overdue.length, "unresolved item")}: ${queue.open} service requests, ${repairs.open} estate repairs and ${overdue.length} overdue improvement actions.`,
      sections: [
        { heading: "Service requests", items: queueItems },
        { heading: "Estate repairs needing attention", empty: "No repair is reopened, unassigned or older than a week.",
          items: repairs.critical.map(item => ({ title: item.title, detail: `${item.age_days} days open · ${item.owner ?? "Nobody assigned"}${item.reopened ? ` · reopened ${item.reopened}×` : ""}`,
            href: `/cases?${query}&kind=facility`, tone: "attention" as const })) },
        { heading: "Overdue improvement actions", empty: "No improvement action is overdue.",
          items: overdue.map(action => ({ title: action.title, detail: `${action.owner} · due ${formatDate(action.due_on)} · ${action.progress}% done`,
            href: `/improvement?${query}`, tone: "attention" as const })) },
      ],
      sources: ["Service requests", "Estate repair cases", "Improvement actions"],
    };
  },
});

export const leadershipAgents: CatalogAgent[] = [institutionalOperations];
