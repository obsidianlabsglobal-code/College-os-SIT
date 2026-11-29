import { db } from "./db";
import { grantApplications, stateLabels } from "./research-grants";
import type { Scope } from "./scope";

// AD-027: research administration, read only. It summarises what each role may already read: grant applications through
// lib/research-grants.ts (its own per-role readers), invention disclosures for the principal as counts only (no titles, so
// no private content is opened), and milestones on approved projects — the department head's own departments, and for the
// principal the projects departments disclosed to the institution. The office sees grants only.

export type GrantRow = { state: keyof typeof stateLabels; label: string; count: number };
export type ProjectMilestones = { id: string; title: string; department: string; lead: string; total: number; done: number; overdue: number };
export type OverdueMilestone = { project: string; title: string; due_on: string; days: number };
export type ResearchAdministration = {
  grants: { rows: GrantRow[]; requested_paise: number; awarded_paise: number };
  disclosures: { awaiting: number; returned: number; protect: number; release: number } | null;
  projects: ProjectMilestones[] | null; overdue: OverdueMilestone[];
};

const milestoneReader: Partial<Record<Scope["role"], string>> = {
  hod: `EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=$1 AND hm.account_id=$2 AND hm.role='hod' AND hm.department_id=p.department_id AND hm.ended_at IS NULL)`,
  principal: `p.disclosure='institution' AND EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=$1 AND hm.account_id=$2 AND hm.role='principal' AND hm.ended_at IS NULL)`,
};

export async function researchAdministration(scope: Scope): Promise<ResearchAdministration | null> {
  if (!["admin", "hod", "principal"].includes(scope.role)) return null;
  const applications = await grantApplications(scope);
  const order = Object.keys(stateLabels) as (keyof typeof stateLabels)[];
  const rows = order.map(state => ({ state, label: stateLabels[state], count: applications.filter(a => a.state === state).length })).filter(row => row.count > 0);
  const grants = { rows, requested_paise: applications.filter(a => a.state !== "draft" && a.state !== "withdrawn").reduce((sum, a) => sum + a.total_paise, 0),
    awarded_paise: applications.reduce((sum, a) => sum + (a.awarded_paise ?? 0), 0) };

  let disclosures: ResearchAdministration["disclosures"] = null;
  if (scope.role === "principal") {
    // Counts only, of disclosures the principal reviews: filed, and the principal is not an inventor on them.
    const { rows: [row] } = await db.query<{ awaiting: number; returned: number; protect: number; release: number }>(`SELECT
        count(*) FILTER (WHERE d.state IN ('filed','under_review'))::int AS awaiting,count(*) FILTER (WHERE d.state='returned')::int AS returned,
        count(*) FILTER (WHERE d.state='protect')::int AS protect,count(*) FILTER (WHERE d.state='release')::int AS release
      FROM ip_disclosure d WHERE d.institution_id=$1 AND d.state NOT IN ('draft','withdrawn')
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='principal' AND m.ended_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM ip_inventor c WHERE (c.institution_id,c.disclosure_id)=(d.institution_id,d.id) AND c.account_id=$2 AND c.ended_at IS NULL AND c.declined_at IS NULL)`,
    [scope.institution, scope.account]);
    disclosures = row;
  }

  const reader = milestoneReader[scope.role];
  if (!reader) return { grants, disclosures, projects: null, overdue: [] };
  const today = "(clock_timestamp() AT TIME ZONE i.timezone)::date";
  const [projects, overdue] = await Promise.all([
    db.query<ProjectMilestones>(`SELECT p.id,p.title,d.name AS department,u.name AS lead,count(m.id)::int AS total,count(m.done_at)::int AS done,
        count(m.id) FILTER (WHERE m.done_at IS NULL AND m.due_on < ${today})::int AS overdue
      FROM research_project p JOIN institution i ON i.id=p.institution_id JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
      JOIN "user" u ON u.id=p.lead_id LEFT JOIN research_milestone m ON (m.institution_id,m.project_id)=(p.institution_id,p.id)
      WHERE p.institution_id=$1 AND p.state='approved' AND ${reader}
      GROUP BY p.id,p.title,d.name,u.name ORDER BY count(m.id) FILTER (WHERE m.done_at IS NULL AND m.due_on < ${today}) DESC,p.title,p.id LIMIT 100`,
    [scope.institution, scope.account]),
    db.query<OverdueMilestone>(`SELECT p.title AS project,m.title,to_char(m.due_on,'YYYY-MM-DD') AS due_on,(${today} - m.due_on)::int AS days
      FROM research_milestone m JOIN research_project p ON (p.institution_id,p.id)=(m.institution_id,m.project_id) JOIN institution i ON i.id=p.institution_id
      WHERE m.institution_id=$1 AND p.state='approved' AND m.done_at IS NULL AND m.due_on < ${today} AND ${reader}
      ORDER BY m.due_on,p.title,m.id LIMIT 50`, [scope.institution, scope.account]),
  ]);
  return { grants, disclosures, projects: projects.rows, overdue: overdue.rows };
}
