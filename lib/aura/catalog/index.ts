import type { CatalogAgent } from "./types";
import { studentAgents } from "./student";
import { studentLearningAgents } from "./student-learning";
import { studentCampusAgents } from "./student-campus";
import { facultyAgents } from "./faculty";
import { facultyWorkflowAgents } from "./faculty-workflow";
import { departmentAgents } from "./department";
import { catalogBAgents } from "./catalog-b";

// Every catalog agent, sorted by registry ID. Each area file exports its own list; add new areas to `areas`.
const areas: CatalogAgent[][] = [studentAgents, studentLearningAgents, studentCampusAgents, facultyAgents, facultyWorkflowAgents, departmentAgents, catalogBAgents];
export const catalog: CatalogAgent[] = areas.flat().sort((a, b) => a.id.localeCompare(b.id));

const ids = new Set<string>(), keys = new Set<string>();
for (const agent of catalog) {
  if (ids.has(agent.id) || keys.has(agent.key)) throw new Error(`Duplicate AURA catalog agent ${agent.id}/${agent.key}`);
  ids.add(agent.id); keys.add(agent.key);
}
