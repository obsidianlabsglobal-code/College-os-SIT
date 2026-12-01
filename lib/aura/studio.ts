import { z } from "zod";
import { audit, WorkflowError } from "../assignments";
import { db, transaction } from "../db";
import type { Role, Scope } from "../scope";
import { catalog } from "./catalog/index";
import { catalogLimits, catalogModel } from "./catalog/runtime";
import { agentDailyCeiling, agentSwitches } from "./catalog/switches";
import { aiStatus, type ProviderStatus } from "../providers/ai";
import { geminiCallSummary } from "../providers/gemini-calls";

// PL-016: AURA agent studio. The office and the principal inspect how every catalog agent is configured: who
// may use it, which access-checked readers it calls and under what permission, its limits, whether it can save anything
// (only after the owner confirms) and whether it needs an AI model, plus how often it ran in this college. Configuration
// lives in code and is reviewed there; nothing here edits an agent, a prompt or a tool, and nothing here runs one.
// The only governed setting is per college: the office switches a predefined catalog agent off or on, with a reason,
// and may lower its daily run limit (never above the catalog default). The catalog runtime refuses a switched-off
// agent before it reads anything. The principal sees the settings and their reasons but does not change them.

const roleNames: Record<Role, string> = { student: "Students", faculty: "Teachers", hod: "Department heads", admin: "Office",
  principal: "Principal", transport: "Transport office", driver: "Drivers" };
const areaNames = { student: "Studies", faculty: "Teaching", department: "Department", leadership: "Leadership", office: "Office",
  community: "Communities", campus: "Campus services" } as const;

/** "list_my_courses" → "List my courses". */
export const plainTool = (name: string) => { const words = name.replace(/_/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

export type StudioAgent = { key: string; label: string; purpose: string; area: string; version: number; roles: string[];
  needsModel: boolean; writes: boolean; maxToolCalls: number; inputs: string[];
  tools: { name: string; permission: string }[]; runs: { total: number; saved: number; lastAt: Date | null };
  enabled: boolean; dailyLimit: number | null; setting: { reason: string; changedAt: Date } | null };
export type StudioChange = { agent: string; label: string; enabled: boolean; dailyLimit: number | null; reason: string; changedAt: Date };
export type Studio = { agents: StudioAgent[]; limits: { perPersonPerHour: number; perCollegePerHour: number; modelCallsPerRun: number; wordsPerAnswer: number };
  modelApproved: boolean; model: ProviderStatus; modelCalls: Awaited<ReturnType<typeof geminiCallSummary>> | null; since: Date; canChange: boolean; dailyCeiling: number; changes: StudioChange[] };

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
  const [switches, { rows: changes }] = await Promise.all([agentSwitches(scope.institution),
    db.query<{ agent: string; enabled: boolean; daily_limit: number | null; reason: string; changed_at: Date }>(
      `SELECT agent,enabled,daily_limit,reason,changed_at FROM aura_agent_setting_change WHERE institution_id=$1 ORDER BY changed_at DESC,id LIMIT 10`,
      [scope.institution])]);
  const labels = new Map(catalog.map(agent => [agent.id, agent.label]));
  const model = aiStatus(scope.institution);
  return {
    since: access.since,
    canChange: scope.role === "admin",
    dailyCeiling: agentDailyCeiling,
    changes: changes.map(c => ({ agent: c.agent, label: labels.get(c.agent) ?? "Retired agent", enabled: c.enabled, dailyLimit: c.daily_limit,
      reason: c.reason, changedAt: c.changed_at })),
    modelApproved: catalogModel(scope.institution) !== null,
    model,
    // Gemini only: how many requests left this college in the last day and how many the guard or the cap refused.
    modelCalls: model.provider === "gemini" ? await geminiCallSummary(scope.institution) : null,
    limits: { perPersonPerHour: catalogLimits.actorPerHour, perCollegePerHour: catalogLimits.institutionPerHour,
      modelCallsPerRun: catalogLimits.maxModelCalls, wordsPerAnswer: catalogLimits.maxWords },
    agents: catalog.map(agent => {
      const r = runs.get(agent.id), setting = switches.get(agent.id);
      return { key: agent.key, label: agent.label, purpose: agent.purpose, area: areaNames[agent.area], version: agent.version,
        roles: agent.roles.map(role => roleNames[role]), needsModel: agent.mode === "model", writes: typeof agent.commit === "function",
        maxToolCalls: Math.min(agent.maxToolCalls, catalogLimits.maxToolCalls), inputs: agent.fields.map(field => field.label),
        tools: agent.tools.map(tool => ({ name: plainTool(tool.name), permission: tool.permission })),
        runs: { total: r?.total ?? 0, saved: r?.saved ?? 0, lastAt: r?.last_at ?? null },
        enabled: setting?.enabled ?? true, dailyLimit: setting?.dailyLimit ?? null,
        setting: setting ? { reason: setting.reason, changedAt: setting.changedAt } : null };
    }),
  };
}

const settingInput = z.object({
  agent: z.string().trim().max(60),
  state: z.enum(["on", "off"], { message: "Choose whether the agent is on or off." }),
  dailyLimit: z.preprocess(value => value === "" || value === null ? undefined : value, z.coerce.number({ message: "Enter the daily limit as a whole number." })
    .int("Enter the daily limit as a whole number.").min(1, "Enter a daily limit of at least 1.")
    .max(agentDailyCeiling, `The daily limit cannot be higher than the catalog default of ${agentDailyCeiling} runs.`).optional()),
  reason: z.string().trim().min(3, "Give a short reason for the change.").max(300, "Keep the reason under 300 characters."),
}).strict();

/**
 * PL-016, office only: switches one predefined catalog agent on or off for this college, or lowers its daily run limit.
 * Blank limit means the catalog default. The setting, its change record and a metadata-only audit event are written in
 * one transaction. Nothing else about the agent can be changed.
 */
export async function setAgentSetting(scope: Scope, raw: unknown) {
  if (scope.role !== "admin") throw new WorkflowError("Only the office can switch AURA agents on or off.");
  const input = settingInput.parse(raw);
  const agent = catalog.find(item => item.key === input.agent);
  if (!agent) throw new WorkflowError("Choose an agent from the catalog.");
  const enabled = input.state === "on";
  const dailyLimit = input.dailyLimit ?? null;
  return transaction(async client => {
    const member = await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,'admin') AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!member.rowCount) throw new WorkflowError("Only the office can switch AURA agents on or off.");
    const { rows: [before] } = await client.query<{ enabled: boolean; daily_limit: number | null }>(
      "SELECT enabled,daily_limit FROM aura_agent_setting WHERE (institution_id,agent)=($1,$2) FOR UPDATE", [scope.institution, agent.id]);
    const was = { enabled: before?.enabled ?? true, dailyLimit: before?.daily_limit ?? null };
    if (was.enabled === enabled && was.dailyLimit === dailyLimit) throw new WorkflowError("This agent already has these settings. Nothing was changed.");
    await client.query(`INSERT INTO aura_agent_setting (institution_id,agent,enabled,daily_limit,reason,changed_by) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (institution_id,agent) DO UPDATE SET enabled=EXCLUDED.enabled,daily_limit=EXCLUDED.daily_limit,reason=EXCLUDED.reason,
        changed_by=EXCLUDED.changed_by,changed_at=clock_timestamp()`, [scope.institution, agent.id, enabled, dailyLimit, input.reason, scope.account]);
    const { rows: [change] } = await client.query<{ id: string }>(`INSERT INTO aura_agent_setting_change (institution_id,agent,enabled,daily_limit,reason,changed_by)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, agent.id, enabled, dailyLimit, input.reason, scope.account]);
    await audit(client, scope, change.id, was.enabled === enabled ? "aura.agent_limit_changed" : enabled ? "aura.agent_switched_on" : "aura.agent_switched_off");
    return { change: change.id, agent: agent.key, enabled, dailyLimit };
  });
}
