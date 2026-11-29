import { administrationAgents } from "./administration";
import { campusAgents } from "./campus";
import { communityAgents } from "./community";
import { leadershipAgents } from "./leadership";
import type { CatalogAgent } from "./types";

// Every AURA catalog agent, in display order. IDs and registry IDs must be unique (checked by the tests).
export const catalogAgents: CatalogAgent[] = [...leadershipAgents, ...administrationAgents, ...communityAgents, ...campusAgents];
