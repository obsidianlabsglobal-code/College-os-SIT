import type { CatalogAgent } from "./types";
import { studentAgents } from "./student";
import { facultyAgents } from "./faculty";
import { departmentAgents } from "./department";
import { catalogBAgents } from "./catalog-b";

// Every catalog agent, in registry order. Each area file exports its own list; add new areas here.
export const catalog: CatalogAgent[] = [...studentAgents, ...facultyAgents, ...departmentAgents, ...catalogBAgents];

const ids = new Set<string>(), keys = new Set<string>();
for (const agent of catalog) {
  if (ids.has(agent.id) || keys.has(agent.key)) throw new Error(`Duplicate AURA catalog agent ${agent.id}/${agent.key}`);
  ids.add(agent.id); keys.add(agent.key);
}
