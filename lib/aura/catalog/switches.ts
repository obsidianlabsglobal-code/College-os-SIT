import type { PoolClient } from "pg";
import { db } from "../../db";

// PL-016: the per-college switch and daily run limit of each catalog agent (db/760). The catalog in code is the
// default: an agent with no row is on, with no daily limit beyond the hourly ones. A college can only switch an agent
// off or lower its daily limit; nothing here adds an agent, a prompt, a reader or a tool.

/** The highest daily limit a college may set for one agent: the catalog's college-wide hourly limit for 24 hours. */
export const agentDailyCeiling = 2000 * 24;

export type AgentSwitch = { agent: string; enabled: boolean; dailyLimit: number | null; reason: string; changedAt: Date };

/** Every agent setting of one college, by catalog agent ID. */
export async function agentSwitches(institution: string, client?: PoolClient) {
  const { rows } = await (client ?? db).query<{ agent: string; enabled: boolean; daily_limit: number | null; reason: string; changed_at: Date }>(
    "SELECT agent,enabled,daily_limit,reason,changed_at FROM aura_agent_setting WHERE institution_id=$1", [institution]);
  return new Map<string, AgentSwitch>(rows.map(row => [row.agent, { agent: row.agent, enabled: row.enabled, dailyLimit: row.daily_limit,
    reason: row.reason, changedAt: row.changed_at }]));
}

/** IDs of the catalog agents this college switched off. */
export async function switchedOffAgents(institution: string) {
  const { rows } = await db.query<{ agent: string }>("SELECT agent FROM aura_agent_setting WHERE institution_id=$1 AND NOT enabled", [institution]);
  return new Set(rows.map(row => row.agent));
}

export const switchedOffMessage = "The office has switched this AURA agent off for your college. Nothing was run. Ask the office if you need it.";
export const dailyLimitMessage = "This AURA agent has reached its daily limit for your college. Try again tomorrow.";
