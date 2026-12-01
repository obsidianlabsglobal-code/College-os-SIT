import { db } from "../db";
import type { Role, Scope } from "../scope";
import { catalog } from "./catalog/index";
import { catalogLimits, catalogModel } from "./catalog/runtime";
import { aiStatus, type ProviderStatus } from "../providers/ai";

// PL-016: AURA agent studio, read-only. The office and the principal inspect how every catalog agent is configured: who
// may use it, which access-checked readers it calls and under what permission, its limits, whether it can save anything
// (only after the owner confirms) and whether it needs an AI model, plus how often it ran in this college. Configuration
// lives in code and is reviewed there; nothing here edits an agent, a prompt or a tool, and nothing here runs one.
// Switching an agent off for one college needs a change to the agent runtime and is not offered.

const roleNames: Record<Role, string> = { student: "Students", faculty: "Teachers", hod: "Department heads", admin: "Office",
  principal: "Principal", transport: "Transport office", driver: "Drivers" };
const areaNames = { student: "Studies", faculty: "Teaching", department: "Department", leadership: "Leadership", office: "Office",
  community: "Communities", campus: "Campus services" } as const;

/** "list_my_courses" → "List my courses". */
export const plainTool = (name: string) => { const words = name.replace(/_/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

export type StudioAgent = { key: string; label: string; purpose: string; area: string; version: number; roles: string[];
  needsModel: boolean; writes: boolean; maxToolCalls: number; inputs: string[];
  tools: { name: string; permission: string }[]; runs: { total: number; saved: number; lastAt: Date | null } };
export type Studio = { agents: StudioAgent[]; limits: { perPersonPerHour: number; perCollegePerHour: number; modelCallsPerRun: number; wordsPerAnswer: number };
  modelApproved: boolean; model: ProviderStatus; since: Date };

/** Office and principal only, while their post is current. Run counts cover the last 30 days in this college. */
export async function agentStudio(scope: Scope): Promise<Studio | null> {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const { rows: [access] } = await db.query<{ ok: boolean; since: Date }>(`SELECT EXISTS (SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3)
    AND ended_at IS NULL) AS ok, clock_timestamp()-interval '30 days' AS since`, [scope.institution, scope.account, scope.role]);
  if (!access.ok) return null;
  const { rows } = await db.query<{ agent: string; total: number; saved: number; last_at: Date | null }>(`SELECT agent,count(*)::int AS total,
      count(*) FILTER (WHERE state='confirmed')::int AS saved,max(created_at) AS last_at
    FROM aura_agent_run WHERE institution_id=$1 AND created_at >= $2 GROUP BY agent`, [scope.institution, access.since]);
  const runs = new Map(rows.map(r => [r.agent, r]));
  return {
    since: access.since,
    modelApproved: catalogModel(scope.institution) !== null,
    model: aiStatus(scope.institution),
    limits: { perPersonPerHour: catalogLimits.actorPerHour, perCollegePerHour: catalogLimits.institutionPerHour,
      modelCallsPerRun: catalogLimits.maxModelCalls, wordsPerAnswer: catalogLimits.maxWords },
    agents: catalog.map(agent => {
      const r = runs.get(agent.id);
      return { key: agent.key, label: agent.label, purpose: agent.purpose, area: areaNames[agent.area], version: agent.version,
        roles: agent.roles.map(role => roleNames[role]), needsModel: agent.mode === "model", writes: typeof agent.commit === "function",
        maxToolCalls: Math.min(agent.maxToolCalls, catalogLimits.maxToolCalls), inputs: agent.fields.map(field => field.label),
        tools: agent.tools.map(tool => ({ name: plainTool(tool.name), permission: tool.permission })),
        runs: { total: r?.total ?? 0, saved: r?.saved ?? 0, lastAt: r?.last_at ?? null } };
    }),
  };
}
