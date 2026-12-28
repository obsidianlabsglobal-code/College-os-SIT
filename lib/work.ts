import { erasuresWaiting } from "./erasure";
import { allocationProposals } from "./allocation";
import { caseKinds, cases, coordinatorRole, type CaseKind } from "./cases";
import { db } from "./db";
import { corrections } from "./corrections";
import { departmentDelivery } from "./course-delivery";
import { requests } from "./connected";
import { developmentRecords, researchProjects } from "./faculty-records";
import { orMissing } from "./part-failure";
import { policyVersions } from "./policies";
import type { Scope } from "./scope";
import { pendingNameCorrections } from "./student-records";
import { condonationQueue } from "./see-eligibility";
import { leaveQueue } from "./staff-leave";
import { pendingStudentCount } from "./student-admission";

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
      href: `/cases?${query}&kind=${c.kind}`, since: c.created_at }));
}

/** A deletion that somebody of the office checked and that needs a second person. */
async function erasureWork(scope: Scope, query: string): Promise<WorkItem[]> {
  const { n, since } = await erasuresWaiting(scope);
  return n ? [{ source: "Data to delete", title: n === 1 ? "1 deletion needs a second person" : `${n} deletions need a second person`, detail: "Somebody checked it. Look at it and decide", href: `/admin/privacy?${query}#erase-title`, since }] : [];
}

const leaveDays = (l: { starts_on: string; ends_on: string }) => `${l.starts_on}${l.ends_on !== l.starts_on ? ` to ${l.ends_on}` : ""}`;

/** Every source is read at the same time; the order of equal items is the order of the sources below. With `missing`, a source that cannot be
 * read is named there and left out; without it the whole queue fails. */
export async function myWork(scope: Scope, query: string, missing?: string[]): Promise<WorkItem[]> {
  const items: WorkItem[] = [], or = <T,>(part: string, read: Promise<T[]>, words: string) => missing ? orMissing(`work.${part}`, read, [], missing, words) : read;
  if (scope.role === "admin") {
    const [open, proposals, mine] = await Promise.all([or("requests", requests(scope, "all", { open: true }), "student requests"),
      or("allocation", allocationProposals(scope), "teaching proposals"), or("cases", caseWork(scope, query), "cases"), or("erasure", erasureWork(scope, query), "data to delete")]).then(([a, b, c, d]) => [a, b, [...c, ...d]] as const);
    for (const r of open)
      if (r.assigned_to === scope.account || !r.assigned_to)
        items.push({ source: "Service request", title: r.description.slice(0, 80), detail: r.assigned_to ? "Assigned to you" : "Needs an owner",
          href: `/requests?${query}&view=${r.assigned_to ? "mine" : "unassigned"}`, since: r.created_at });
    for (const p of proposals) if (p.state === "proposed")
      items.push({ source: "Teaching allocation", title: `${p.faculty} → ${p.offering}`, detail: `Proposed by ${p.proposed_by}`, href: `/overview?${query}#allocation-decisions`, since: p.created_at });
    items.push(...mine);
  }
  if (scope.role === "hod") {
    // 8 Dec sweep: the HOD's daily decisions belong here too, so My work never says "nothing is waiting" while they wait.
    const [delivery, development, research, joining, leave, condonations, mine] = await Promise.all([or("course-plans", departmentDelivery(scope), "course plans"),
      or("development", developmentRecords(scope), "development records"), or("research", researchProjects(scope), "research proposals"),
      missing ? orMissing("work.joining", pendingStudentCount(scope), 0, missing, "students waiting to join") : pendingStudentCount(scope),
      or("leave", leaveQueue(scope), "leave requests"), or("condonation", condonationQueue(scope), "condonation requests"), or("cases", caseWork(scope, query), "cases")]);
    for (const d of delivery) if (d.plan === "submitted")
      items.push({ source: "Course plan", title: `${d.course} · ${d.section}`, detail: "Awaiting your approval", href: `/overview?${query}#plan-${d.offering}`, since: null });
    for (const r of development) if (r.state === "submitted")
      items.push({ source: "Development record", title: r.title, detail: `${r.faculty} · ${r.hours} h`, href: `/growth?${query}`, since: null });
    for (const p of research) if (p.state === "proposed")
      items.push({ source: "Research proposal", title: p.title, detail: `Lead ${p.lead}`, href: `/growth?${query}`, since: null });
    if (joining) items.push({ source: "Student approvals", title: `${joining} ${joining === 1 ? "student is" : "students are"} waiting to join`, detail: "Check each name and USN",
      href: `/approvals/students?${query}`, since: null });
    for (const l of leave) items.push({ source: "Leave", title: `${l.teacher} · ${leaveDays(l)}`, detail: "Awaiting your decision", href: `/leave?${query}`, since: l.created_at });
    for (const k of condonations) if (k.state === "requested")
      items.push({ source: "Attendance condonation", title: `${k.student} · ${k.course}`, detail: "Awaiting your recommendation", href: `/eligibility?${query}`, since: k.created_at });
    items.push(...mine);
  }
  if (scope.role === "principal") {
    const [policies, names, leave, condonations, erasing] = await Promise.all([or("policies", policyVersions(scope), "policies"),
      or("names", pendingNameCorrections(scope), "name corrections"), or("leave", leaveQueue(scope), "leave requests"), or("condonation", condonationQueue(scope), "condonation requests"), or("erasure", erasureWork(scope, query), "data to delete")]);
    items.push(...erasing);
    for (const v of policies) if (v.state === "draft")
      items.push({ source: "Policy", title: `${v.title} · version ${v.version}`, detail: "Awaiting your approval", href: `/policies?${query}`, since: null });
    for (const n of names)
      items.push({ source: "Name correction", title: `${n.old_name} → ${n.new_name}`, detail: "Awaiting your decision", href: `/approvals/delegated?${query}#names-title`, since: n.requested_at });
    for (const l of leave) items.push({ source: "Leave", title: `${l.teacher} · ${leaveDays(l)}`, detail: "Sent on by the HOD for your decision", href: `/leave?${query}`, since: l.created_at });
    for (const k of condonations) if (k.state === "recommended")
      items.push({ source: "Attendance condonation", title: `${k.student} · ${k.course}`, detail: "Recommended by the HOD", href: `/eligibility?${query}`, since: k.created_at });
  }
  if (scope.role === "faculty") {
    const [asked, mine] = await Promise.all([or("corrections", corrections(scope), "attendance corrections"), or("cases", caseWork(scope, query), "cases")]);
    for (const c of asked)
      items.push({ source: "Attendance correction", title: `${c.course} · ${c.section}`, detail: c.student, href: `/timetable?${query}#corrections`, since: c.created_at });
    items.push(...mine);
  }
  return items.sort((a, b) => (a.since?.getTime() ?? 0) - (b.since?.getTime() ?? 0));
}
