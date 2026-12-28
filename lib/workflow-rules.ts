import type { PoolClient } from "pg";
import { audit, WorkflowError } from "./assignments";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// AD-020: the transition, ownership and audit rules shared by NEXUS workflows. The case engine (lib/cases.ts, ten kinds),
// fee review (lib/fee-review-record.ts) and purchase orders (lib/procurement.ts) go through these, so each step:
//   1. runs inside the caller's transaction and holds the actor's current role under a share lock, so a membership that
//      ends during the step stops it;
//   2. keeps maker and checker apart where a workflow needs a second person;
//   3. records one metadata-only audit event (actor, entity, action, revision, subject), never the content.

/** The actor currently holds this role here; the row stays locked until the transaction ends. */
export async function holdsRole(client: PoolClient, scope: Scope, role: string = scope.role) {
  return (await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount === 1;
}

/** Throws unless the actor currently holds the role. */
export async function requireRole(client: PoolClient, scope: Scope, role: Scope["role"] = scope.role, message?: string) {
  if (scope.role !== role) throw message ? new WorkflowError(message) : onlyFor(role);
  if (!(await holdsRole(client, scope, role))) throw message ? new WorkflowError(message) : stale();
}

/** A second person decides: the checker may not be the maker. */
export function requireSecondPerson(maker: string | null | undefined, checker: string, message = "Another person must take this step.") {
  if (maker && maker === checker) throw new WorkflowError(message);
}

/** The one audit event a transition leaves. */
export function recordTransition(client: PoolClient, scope: Scope, entity: string, action: string, revision?: number, subject?: string) {
  return audit(client, scope, entity, action, revision, subject);
}
