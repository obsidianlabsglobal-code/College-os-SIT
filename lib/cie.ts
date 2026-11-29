import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { hasDuty } from "./delegation";

// SA-015: continuous internal evaluation components. A current teacher of an offering proposes the whole set (each component's
// name, kind, maximum marks, weight and optionally the published internal sitting it is held in); weights must total 100.
// The head of the course's department approves or returns it. Approved sets never change: a revision is a new version that
// replaces the approved set only when it is approved. Students on the course see only the approved set.
export const CIE_TOTAL_WEIGHT = 100;
/** Component rows offered on the proposal form; blank rows are ignored. */
export const CIE_ROWS = 6;
export const cieKinds = { written_test: "Written test", quiz: "Quiz", assignment: "Assignment", lab: "Lab work", project: "Project" } as const;
export type CieKind = keyof typeof cieKinds;
const unavailable = () => new WorkflowError("This action is unavailable.");

const component = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(Object.keys(cieKinds) as [CieKind, ...CieKind[]]),
  max_marks: z.coerce.number().int().min(1).max(200),
  weight: z.coerce.number().int().min(1).max(100),
  sitting: z.uuid().optional(),
});
const proposeInput = z.object({ offering: z.uuid(), note: z.string().trim().max(500).optional(), components: z.array(component).min(1).max(10) });

async function holds(client: PoolClient, scope: Scope, role: Scope["role"]) {
  return scope.role === role && !!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount;
}
const headsOffering = (offering: string) => `EXISTS (SELECT 1 FROM offering ho JOIN course hc ON (hc.institution_id,hc.id)=(ho.institution_id,ho.course_id)
  JOIN membership hm ON hm.institution_id=hc.institution_id AND hm.department_id=hc.department_id
  WHERE ho.institution_id=$1 AND ho.id=${offering} AND hm.account_id=$2 AND hm.role='hod' AND hm.ended_at IS NULL)`;

/** A current teacher of the offering proposes its CIE components; weights total 100 and linked sittings are its published internal ones. */
export async function proposeCie(scope: Scope, raw: unknown) {
  const input = proposeInput.parse(raw);
  const names = new Set(input.components.map(c => c.name.toLowerCase()));
  if (names.size !== input.components.length) throw new WorkflowError("Give each component a different name.");
  const total = input.components.reduce((sum, c) => sum + c.weight, 0);
  if (total !== CIE_TOTAL_WEIGHT) throw new WorkflowError(`The weights add up to ${total}%. They must total ${CIE_TOTAL_WEIGHT}%.`);
  return transaction(async client => {
    if (!(await holds(client, scope, "faculty"))) throw unavailable();
    const { rowCount: teaches } = await client.query(`SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty' AND ended_at IS NULL FOR SHARE`,
      [scope.institution, input.offering, scope.account]);
    if (!teaches) throw new WorkflowError("You can propose components only for a course you currently teach.");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`cie:${scope.institution}:${input.offering}`]);
    const sittings = [...new Set(input.components.flatMap(c => c.sitting ? [c.sitting] : []))];
    if (sittings.length) {
      const { rowCount } = await client.query(`SELECT 1 FROM exam_sitting WHERE institution_id=$1 AND offering_id=$2 AND id=ANY($3) AND kind='internal' AND state='published'`,
        [scope.institution, input.offering, sittings]);
      if (rowCount !== sittings.length) throw new WorkflowError("Link only published internal sittings of this course.");
    }
    const { rows: [head] } = await client.query<{ waiting: boolean; version: number }>(`SELECT bool_or(state='proposed') AS waiting,coalesce(max(version),0)+1 AS version
      FROM cie_plan WHERE institution_id=$1 AND offering_id=$2`, [scope.institution, input.offering]);
    if (head.waiting) throw new WorkflowError("A proposal for this course is already waiting for the department head.");
    const { rows: [plan] } = await client.query<{ id: string }>(`INSERT INTO cie_plan (institution_id,offering_id,version,note,proposed_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [scope.institution, input.offering, head.version, input.note || null, scope.account]);
    for (const [i, c] of input.components.entries())
      await client.query(`INSERT INTO cie_component (institution_id,plan_id,position,name,kind,max_marks,weight,sitting_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [scope.institution, plan.id, i + 1, c.name, c.kind, c.max_marks, c.weight, c.sitting ?? null]);
    await audit(client, scope, plan.id, "cie.proposed", head.version);
    return plan.id;
  });
}

const decideInput = z.object({ plan: z.uuid(), decision: z.enum(["approved", "returned"]), reason: z.string().trim().max(500).optional() })
  .refine(v => v.decision === "approved" || !!v.reason, { message: "Give the teacher a reason when you return a proposal." });

/** The head of the course's department approves (replacing the approved set) or returns a proposal with a reason. */
export async function decideCie(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "hod"))) throw unavailable();
    const { rows: [plan] } = await client.query<{ offering_id: string; state: string; version: number; heads: boolean }>(
      `SELECT p.offering_id,p.state,p.version,${headsOffering("p.offering_id")} AS heads FROM cie_plan p WHERE p.institution_id=$1 AND p.id=$3 FOR UPDATE`,
      [scope.institution, scope.account, input.plan]);
    if (!plan || !plan.heads) throw unavailable();
    if (plan.state !== "proposed") throw new WorkflowError("This proposal is already decided.");
    if (input.decision === "approved") {
      const { rows: [check] } = await client.query<{ total: number; cancelled: number }>(`SELECT sum(c.weight)::int AS total,
          count(*) FILTER (WHERE c.sitting_id IS NOT NULL AND e.state IS DISTINCT FROM 'published')::int AS cancelled
        FROM cie_component c LEFT JOIN exam_sitting e ON (e.institution_id,e.id)=(c.institution_id,c.sitting_id)
        WHERE c.institution_id=$1 AND c.plan_id=$2`, [scope.institution, input.plan]);
      if (check.total !== CIE_TOTAL_WEIGHT) throw new WorkflowError(`The weights add up to ${check.total}%; return the proposal for correction.`);
      if (check.cancelled) throw new WorkflowError("A linked sitting is no longer published; return the proposal for correction.");
      await client.query(`UPDATE cie_plan SET state='replaced' WHERE institution_id=$1 AND offering_id=$2 AND state='approved'`, [scope.institution, plan.offering_id]);
    }
    await client.query(`UPDATE cie_plan SET state=$3,decided_by=$4,decided_at=clock_timestamp(),reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.plan, input.decision, scope.account, input.reason || null]);
    await audit(client, scope, input.plan, `cie.${input.decision}`, plan.version);
  });
}

export type CieComponent = { position: number; name: string; kind: CieKind; max_marks: number; weight: number;
  sitting_id: string | null; sitting: string | null; sitting_start: Date | null };
export type CiePlan = { id: string; version: number; state: "proposed" | "approved" | "returned" | "replaced"; note: string | null; proposer: string;
  proposed_at: Date; decider: string | null; decided_at: Date | null; reason: string | null; components: CieComponent[] };
export type CieCourse = { offering_id: string; course: string; section: string; term: string; approved: CiePlan | null; proposed: CiePlan | null;
  returned: CiePlan | null; can_propose: boolean; can_decide: boolean };

/**
 * CIE components per offering the reader may see. Students on the course: the approved set only. Teachers of the offering: the
 * approved set, the waiting proposal and the latest returned one. The course's department head: the approved set and the waiting
 * proposal, which they decide. The principal and the exam cell: approved sets.
 */
export async function cieCourses(scope: Scope): Promise<CieCourse[]> {
  const examCell = await hasDuty(scope, "exam_cell");
  const { rows: offerings } = await db.query<{ offering_id: string; course: string; section: string; term: string; teacher: boolean; head: boolean }>(`
    SELECT o.id AS offering_id,c.name AS course,s.name AS section,t.name AS term,
      ($3='faculty' AND EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL)) AS teacher,
      ($3='hod' AND ${headsOffering("o.id")}) AS head
    FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    WHERE o.institution_id=$1 AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
      AND ($3='principal' OR $4
        OR ($3 IN ('faculty','student') AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
          WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL))
        OR ($3='hod' AND ${headsOffering("o.id")}))
    ORDER BY c.name,s.name,t.name`, [scope.institution, scope.account, scope.role, examCell]);
  if (!offerings.length) return [];
  const { rows: plans } = await db.query<CiePlan & { offering_id: string }>(`SELECT p.id,p.offering_id,p.version,p.state,p.note,pu.name AS proposer,p.proposed_at,
      du.name AS decider,p.decided_at,p.reason,
      coalesce((SELECT json_agg(json_build_object('position',k.position,'name',k.name,'kind',k.kind,'max_marks',k.max_marks,'weight',k.weight,
          'sitting_id',k.sitting_id,'sitting',e.title,'sitting_start',lower(e.slot)) ORDER BY k.position)
        FROM cie_component k LEFT JOIN exam_sitting e ON (e.institution_id,e.id)=(k.institution_id,k.sitting_id)
        WHERE (k.institution_id,k.plan_id)=(p.institution_id,p.id)),'[]') AS components
    FROM cie_plan p JOIN "user" pu ON pu.id=p.proposed_by LEFT JOIN "user" du ON du.id=p.decided_by
    WHERE p.institution_id=$1 AND p.offering_id=ANY($2) AND p.state<>'replaced' ORDER BY p.version DESC`, [scope.institution, offerings.map(o => o.offering_id)]);
  return offerings.map(o => {
    const mine = plans.filter(p => p.offering_id === o.offering_id).map(p => ({ ...p, components: p.components.map(k => ({ ...k,
      sitting_start: k.sitting_start ? new Date(k.sitting_start) : null })) }));
    const approved = mine.find(p => p.state === "approved") ?? null;
    const proposed = o.teacher || o.head ? mine.find(p => p.state === "proposed") ?? null : null;
    // The teacher sees a returned proposal (with its reason) until they propose again or an approval follows it.
    const returned = o.teacher && mine[0]?.state === "returned" ? mine[0] : null;
    return { offering_id: o.offering_id, course: o.course, section: o.section, term: o.term, approved, proposed, returned,
      can_propose: o.teacher && !proposed, can_decide: o.head && !!proposed };
  });
}
