import { z } from "zod";
import { WorkflowError } from "./assignments";
import { db } from "./db";
import type { Scope } from "./scope";

// DH-026: the head of department's view of INV-009's dependency graph, limited to hand-offs that touch their own
// department. Each link is one step between two units, measured from the records' own timestamps exactly as INV-009
// measures them: when the waiting started, when the other unit acted, and how long records still waiting have waited.
//   Waiting on other offices: teaching allocation proposals and laboratory bookings the department sent to the office,
//     purchase requests the office has not yet sent on, and purchase requests waiting for the principal.
//   Waiting on your department: department cases, attendance exception requests, and attendance corrections on the
//     department's classes.
// Every query re-checks the caller's current HOD post; a department they do not head is refused. Medians are withheld
// for links with fewer than three records, as in INV-009. A link shows where time passed, not why.

export type DependencyLink = { direction: "outgoing" | "incoming"; workflow: string; from_unit: string; to_unit: string; records: number;
  waiting: number; median_hours: number | null; hours: number; oldest_waiting_hours: number | null };
export type DependencyItem = { workflow: string; title: string; waiting_on: string; since: Date; href: string };
export type DepartmentDependencies = { departments: { id: string; name: string }[]; department: string | null; from: string; to: string;
  links: DependencyLink[]; open: DependencyItem[] };

export const dependencyLabels: Record<string, string> = {
  allocation: "Teaching allocation proposals", lab: "Laboratory bookings", purchase: "Purchase requests", purchase_decision: "Purchase requests",
  department_case: "Department cases", exception: "Attendance exception requests", correction: "Attendance corrections",
};

const input = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional(), department: z.uuid().optional() }).strict()
  .refine(w => !w.from || !w.to || w.from <= w.to, "The end date must be on or after the start date.")
  .refine(w => !w.from || !w.to || (Date.parse(w.to) - Date.parse(w.from)) / 86400000 <= 366, "Choose a period of at most one year.");

const hours = (expression: string) => `extract(epoch FROM ${expression})/3600`;
const median = (expression: string) =>
  `CASE WHEN count(${expression}) >= 3 THEN round((percentile_cont(0.5) WITHIN GROUP (ORDER BY ${expression}))::numeric,1)::float8 END`;

// $1 institution, $2 account, $3 department filter (or null), $4/$5 the period in the institution's own dates.
// `dept` is the set of departments the caller heads right now, narrowed to the chosen one.
const steps = `WITH dept AS (SELECT department_id AS id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL
      AND ($3::uuid IS NULL OR department_id=$3)),
  step AS (
    SELECT 'outgoing' AS direction,'allocation' AS workflow,'Your department' AS from_unit,'Office' AS to_unit,p.id,p.created_at AS start_at,p.decided_at AS end_at,
      'Teaching allocation · '||c.name||' · '||s.name AS title,'/overview#allocation-title' AS href
    FROM allocation_proposal p JOIN offering o ON (o.institution_id,o.id)=(p.institution_id,p.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE p.institution_id=$1 AND c.department_id IN (SELECT id FROM dept)
    UNION ALL
    SELECT 'outgoing','lab','Your department','Office',b.id,b.created_at,b.decided_at,
      'Laboratory booking · '||r.name||' · '||to_char(lower(b.slot) AT TIME ZONE i.timezone,'DD Mon YYYY FMHH12:MI AM'),'/facilities/labs#allocation-'||a.id
    FROM facility_booking b JOIN lab_allocation a ON (a.institution_id,a.id)=(b.institution_id,b.allocation_id)
    JOIN campus_resource r ON (r.institution_id,r.id)=(b.institution_id,b.resource_id) JOIN institution i ON i.id=b.institution_id
    WHERE b.institution_id=$1 AND a.department_id IN (SELECT id FROM dept) AND NOT (b.state='cancelled' AND b.decided_at IS NULL)
    UNION ALL
    SELECT 'outgoing','purchase','Your department','Office',q.id,q.requested_at,q.submitted_at,'Purchase · '||q.item,'/procurement#purchase-'||q.id
    FROM procurement_request q WHERE q.institution_id=$1 AND q.department_id IN (SELECT id FROM dept) AND NOT (q.state='withdrawn' AND q.submitted_at IS NULL)
    UNION ALL
    SELECT 'outgoing','purchase_decision','Office','Principal',q.id,q.submitted_at,q.decided_at,'Purchase · '||q.item,'/procurement#purchase-'||q.id
    FROM procurement_request q WHERE q.institution_id=$1 AND q.department_id IN (SELECT id FROM dept) AND q.submitted_at IS NOT NULL AND q.state<>'withdrawn'
    UNION ALL
    SELECT 'incoming','department_case',CASE WHEN EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=k.institution_id AND x.account_id=k.opened_by
        AND x.role='student') THEN 'Students' ELSE 'Staff' END,'Your department',k.id,k.created_at,k.closed_at,k.title,'/cases?kind='||k.kind||'#case-'||k.id
    FROM case_record k WHERE k.institution_id=$1 AND k.kind IN ('support','department','integrity') AND k.department_id IN (SELECT id FROM dept)
    UNION ALL
    SELECT 'incoming','exception','Students','Your department',e.id,e.created_at,e.decided_at,'Attendance exception request','/attendance-exceptions#exception-'||e.id
    FROM attendance_exception e WHERE e.institution_id=$1 AND EXISTS (SELECT 1 FROM roster ro JOIN offering o ON (o.institution_id,o.id)=(ro.institution_id,ro.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE ro.institution_id=e.institution_id AND ro.account_id=e.student_id AND ro.role='student' AND ro.ended_at IS NULL AND c.department_id IN (SELECT id FROM dept))
    UNION ALL
    SELECT 'incoming','correction','Students','Teachers in your department',k.id,k.created_at,k.decided_at,
      'Attendance correction · '||c.name||' · '||sec.name,NULL
    FROM attendance_correction k JOIN class_session s ON (s.institution_id,s.id)=(k.institution_id,k.session_id)
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
    WHERE k.institution_id=$1 AND c.department_id IN (SELECT id FROM dept))`;

/** Links and open items for the caller's departments (or the one chosen). The period defaults to the last 90 days. */
export async function departmentDependencies(scope: Scope, raw: unknown = {}): Promise<DepartmentDependencies> {
  if (scope.role !== "hod") throw new WorkflowError("Department dependencies are available to heads of department.");
  const choice = input.parse(raw);
  const { rows: departments } = await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d JOIN membership m
      ON m.institution_id=d.institution_id AND m.department_id=d.id AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL
    WHERE d.institution_id=$1 ORDER BY d.name`, [scope.institution, scope.account]);
  if (!departments.length) throw new WorkflowError("Department dependencies are available to heads of department.");
  if (choice.department && !departments.some(row => row.id === choice.department)) throw new WorkflowError("Choose a department you head.");
  const { rows: [period] } = await db.query<{ from: string; to: string }>(`SELECT to_char(coalesce($2::date,coalesce($3::date,today)-89),'YYYY-MM-DD') AS from,
      to_char(coalesce($3::date,today),'YYYY-MM-DD') AS to
    FROM (SELECT (clock_timestamp() AT TIME ZONE timezone)::date AS today FROM institution WHERE id=$1) t`, [scope.institution, choice.from ?? null, choice.to ?? null]);
  if (period.from > period.to) throw new WorkflowError("The end date must be on or after the start date.");
  const args = [scope.institution, scope.account, choice.department ?? null, period.from, period.to];
  const window = `start_at >= ($4::date)::timestamp AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1)
    AND start_at < ($5::date+1)::timestamp AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1)`;
  const [links, open] = await Promise.all([
    db.query<DependencyLink>(`${steps}
      SELECT direction,workflow,from_unit,to_unit,count(*)::int AS records,count(*) FILTER (WHERE end_at IS NULL)::int AS waiting,
        ${median(hours("end_at-start_at"))} AS median_hours,
        round((coalesce(sum(${hours("coalesce(end_at,clock_timestamp())-start_at")}),0))::numeric,1)::float8 AS hours,
        round((max(${hours("clock_timestamp()-start_at")}) FILTER (WHERE end_at IS NULL))::numeric,1)::float8 AS oldest_waiting_hours
      FROM step WHERE ${window} GROUP BY 1,2,3,4 ORDER BY 1 DESC,8 DESC,2`, args),
    // Everything still waiting right now, whenever it started, oldest first.
    db.query<DependencyItem>(`${steps}
      SELECT workflow,title,to_unit AS waiting_on,start_at AS since,href FROM step WHERE end_at IS NULL AND href IS NOT NULL
      ORDER BY direction DESC,start_at LIMIT 60`, args.slice(0, 3))]);
  return { departments, department: choice.department ?? null, from: period.from, to: period.to, links: links.rows, open: open.rows };
}

// DH SLA ageing (Design Bible row 112): every hand-off still waiting now, whenever it started, counted by how long it has
// waited and by whether it waits on the department or on another office. Same steps and HOD re-check as above; counts only.
export const ageBuckets = ["Under a day", "1 to 3 days", "3 to 7 days", "1 to 2 weeks", "2 to 4 weeks", "Over 4 weeks"] as const;
export type WaitingAge = { label: typeof ageBuckets[number]; ours: number; theirs: number };
export async function waitingAges(scope: Scope, department?: string): Promise<WaitingAge[]> {
  if (scope.role !== "hod") return [];
  const chosen = department && z.uuid().safeParse(department).success ? department : null;
  const { rows } = await db.query<{ bucket: number; ours: number; theirs: number }>(`${steps}
    SELECT CASE WHEN h < 24 THEN 0 WHEN h < 72 THEN 1 WHEN h < 168 THEN 2 WHEN h < 336 THEN 3 WHEN h < 672 THEN 4 ELSE 5 END AS bucket,
      count(*) FILTER (WHERE to_unit='Your department')::int AS ours,count(*) FILTER (WHERE to_unit<>'Your department')::int AS theirs
    FROM (SELECT to_unit,${hours("clock_timestamp()-start_at")} AS h FROM step WHERE end_at IS NULL) waiting GROUP BY 1`,
  [scope.institution, scope.account, chosen]);
  return ageBuckets.map((label, index) => { const row = rows.find(r => r.bucket === index); return { label, ours: row?.ours ?? 0, theirs: row?.theirs ?? 0 }; });
}
