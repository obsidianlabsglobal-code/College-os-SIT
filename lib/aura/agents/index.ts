import { administrationAgents } from "./administration";
import { administrationServicesAgents } from "./administration-services";
import { campusAgents } from "./campus";
import { campusTransportAgents } from "./campus-transport";
import { communityAgents } from "./community";
import { communityProgramsAgents } from "./community-programs";
import { leadershipAgents } from "./leadership";
import type { CatalogAgent } from "./types";

// Every AURA catalog agent, in display order. IDs and registry IDs must be unique (checked by the tests).
export const catalogAgents: CatalogAgent[] = [
  ...leadershipAgents, ...administrationAgents, ...administrationServicesAgents,
  ...communityAgents, ...communityProgramsAgents, ...campusTransportAgents, ...campusAgents,
];
