import { caseKinds, cases, coordinatorRole, type CaseKind } from "./cases";
import { db } from "./db";
import { requests } from "./connected";
import { orMissing } from "./part-failure";
import type { Scope } from "./scope";
import { waitingApart, waitingFor, waitingKind } from "./waiting";

// AD-018: one queue of records that need an action from the caller, drawn from each workflow's own read model and
// authority rules. Nothing here grants access; an item appears only if its source would already show it as actionable.
export type WorkItem = { source: string; title: string; detail: string; href: string; since: Date | null };

/** Open cases that wait for the caller: their own, and those with no owner where their role gives out the cases. */
export async function caseWork(scope: Scope, query: string): Promise<WorkItem[]> {
  // Ask first which kinds have anything open for them at all: one read on a quiet day instead of one for each kind. It decides nothing
  // else; what they may see is still decided by cases().
  const { rows: open } = await db.query<{ kind: CaseKind }>(`SELECT DISTINCT kind FROM case_record WHERE institution_id=$1 AND kind=ANY($2) AND state IN ('open','in_progress')
    AND (assigned_to=$3 OR assigned_to IS NULL)`, [scope.institution, caseKinds[scope.role], scope.account]);
  const kinds = await Promise.all(caseKinds[scope.role].filter(kind => open.some(o => o.kind === kind)).map(kind => cases(scope, kind, { open: true })));
  return kinds.flat().filter(c => c.assigned_to === scope.account || (scope.role === coordinatorRole(c.kind) && !c.assigned_to))
    .map(c => ({ source: "Case", title: c.title, detail: c.assigned_to ? `Assigned to you · ${c.state === "open" ? "not started" : "in progress"}` : "Needs an owner",
      href: `/cases?${query}&kind=${c.kind}&item=${c.id}`, since: c.created_at }));
}

/** Every source is read at the same time; the order of equal items is the order of the sources below. With `missing`, a source that cannot be
 * read is named there and left out; without it the whole queue fails. What one person asks and another decides is in lib/waiting.ts. */
export async function myWork(scope: Scope, query: string, missing?: string[]): Promise<WorkItem[]> {
  if (scope.role === "student") return [];
  const or = <T,>(part: string, read: Promise<T[]>, words: string) => missing ? orMissing(`work.${part}`, read, [], missing, words) : read;
  const who = [scope.institution, scope.account, scope.role] as const;
  const [open, asked, mine] = await Promise.all([scope.role === "admin" ? or("requests", requests(scope, "all", { open: true }), "student requests") : [],
    missing ? waitingFor(...who).catch(() => waitingApart(...who, missing)) : waitingFor(...who), scope.role === "principal" ? [] : or("cases", caseWork(scope, query), "cases")]);
  return [
    ...open.filter(r => r.assigned_to === scope.account || !r.assigned_to).map(r => ({ source: "Service request", title: r.description.slice(0, 80), detail: r.assigned_to ? "Assigned to you" : "Needs an owner",
      href: `/requests?${query}&view=${r.assigned_to ? "mine" : "unassigned"}&item=${r.id}`, since: r.created_at })),
    ...asked.map(a => { const w = waitingKind(`decide_${a.key}`)!; return { source: w.source, title: a.n > 1 ? `${a.n} ${w.many}` : a.title, detail: a.n > 1 ? "" : a.detail, href: w.href(query, a.id, a.place), since: a.since }; }),
    ...mine,
  ].sort((a, b) => (a.since?.getTime() ?? 0) - (b.since?.getTime() ?? 0));
}
