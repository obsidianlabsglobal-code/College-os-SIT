import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// CR-033: the office lists graduating students in a cohort year and records the outcomes it verified against evidence.
// The aggregate counts each graduate once per outcome type, out of the graduates the office listed for that year.
export const outcomeKinds = ["placement", "higher_studies", "entrepreneurship"] as const;
export const outcomeKindLabel: Record<typeof outcomeKinds[number], string> = {
  placement: "Employment", higher_studies: "Higher studies", entrepreneurship: "Own venture",
};
export const outcomeDefinitions = [
  "Graduates: students the office listed in that graduating year. Each student belongs to one year only.",
  "Employment: a job offer or appointment the office checked against an offer letter or employer confirmation.",
  "Higher studies: admission to a degree programme the office checked against an admission letter or enrolment proof.",
  "Own venture: a registered business or incubated venture the office checked against registration or incubator records.",
  "Each graduate counts at most once in each column. A graduate with two outcome types counts once in each of those columns and once under “Any verified outcome”.",
  "Self-reported, unverified and retracted outcomes are not counted. “No verified outcome” means none is recorded yet, not that the graduate has none.",
];
const admin = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL";
const student = z.string().min(1).max(100);
const command = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("graduate-add"), student, year: z.coerce.number().int().min(2000).max(2100) }),
  z.object({ operation: z.literal("graduate-outcome"), student, kind: z.enum(outcomeKinds), evidence: z.string().trim().min(1).max(500) }),
  z.object({ operation: z.literal("graduate-retract"), id: z.uuid() }),
]);
const unavailable = () => new WorkflowError("Graduate outcomes are unavailable.");

export async function changeGraduateOutcome(scope: Scope, raw: unknown) {
  if (scope.role !== "admin") throw unavailable();
  const input = command.parse(raw);
  return transaction(async client => {
    if (!(await client.query(admin + " FOR SHARE", [scope.institution, scope.account])).rowCount) throw unavailable();
    let entity: string | undefined;
    let subject: string | undefined;
    if (input.operation === "graduate-add") {
      const added = await client.query(`INSERT INTO graduate_cohort_member (institution_id,student_id,graduation_year,added_by)
        SELECT $1,$3,$4,$2 WHERE EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$3 AND role='student')
        ON CONFLICT DO NOTHING`, [scope.institution, scope.account, input.student, input.year]);
      if (!added.rowCount) throw new WorkflowError("Choose a student of this college who is not already in a graduating year.");
      entity = scope.institution; subject = input.student;
    } else if (input.operation === "graduate-outcome") {
      const saved = await client.query<{ id: string }>(`INSERT INTO graduate_outcome (institution_id,student_id,kind,evidence,verified_by)
        SELECT institution_id,student_id,$4,$5,$2 FROM graduate_cohort_member WHERE institution_id=$1 AND student_id=$3
        ON CONFLICT DO NOTHING RETURNING id`, [scope.institution, scope.account, input.student, input.kind, input.evidence]);
      entity = saved.rows[0]?.id;
      if (!entity) throw new WorkflowError("Add the student to a graduating year first. A graduate holds one current outcome of each type; retract it to correct it.");
      subject = input.student;
    } else {
      const { rows: [row] } = await client.query<{ id: string; student_id: string }>(`UPDATE graduate_outcome SET retracted_by=$2,retracted_at=clock_timestamp()
        WHERE institution_id=$1 AND id=$3 AND retracted_at IS NULL RETURNING id,student_id`, [scope.institution, scope.account, input.id]);
      if (!row) throw new WorkflowError("This outcome is unavailable or already retracted.");
      entity = row.id; subject = row.student_id;
    }
    await audit(client, scope, entity, `career.${input.operation}`, undefined, subject);
  });
}

export type CohortSummary = { year: number; graduates: number; placement: number; higher_studies: number; entrepreneurship: number; any: number; none: number };
/** Per graduating year, for a current office member or the principal. */
export async function graduateOutcomeSummary(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  return (await db.query<CohortSummary>(`SELECT g.graduation_year AS year,count(*)::int AS graduates,
      count(*) FILTER (WHERE 'placement'=ANY(o.kinds))::int AS placement,count(*) FILTER (WHERE 'higher_studies'=ANY(o.kinds))::int AS higher_studies,
      count(*) FILTER (WHERE 'entrepreneurship'=ANY(o.kinds))::int AS entrepreneurship,
      count(*) FILTER (WHERE cardinality(o.kinds)>0)::int AS any,count(*) FILTER (WHERE cardinality(o.kinds)=0)::int AS none
    FROM graduate_cohort_member g CROSS JOIN LATERAL (SELECT ARRAY(SELECT DISTINCT go.kind FROM graduate_outcome go
      WHERE go.institution_id=g.institution_id AND go.student_id=g.student_id AND go.retracted_at IS NULL) AS kinds) o
    WHERE g.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    GROUP BY g.graduation_year ORDER BY g.graduation_year DESC LIMIT 10`, [scope.institution, scope.account, scope.role])).rows;
}

/** The office's working list: graduates with their current outcomes and evidence, and students it can still add. */
export async function graduateRecords(scope: Scope) {
  if (scope.role !== "admin" || !(await db.query(admin, [scope.institution, scope.account])).rowCount) return null;
  const [graduates, outcomes, candidates] = await Promise.all([
    db.query<{ student_id: string; name: string; year: number }>(`SELECT g.student_id,${studentName("$1", "u.id", "u.name")} AS name,g.graduation_year AS year FROM graduate_cohort_member g
      JOIN "user" u ON u.id=g.student_id WHERE g.institution_id=$1 ORDER BY g.graduation_year DESC,name,g.student_id LIMIT 300`, [scope.institution]),
    db.query<{ id: string; student_id: string; kind: typeof outcomeKinds[number]; evidence: string; verified_at: Date }>(`SELECT id,student_id,kind,evidence,verified_at
      FROM graduate_outcome WHERE institution_id=$1 AND retracted_at IS NULL ORDER BY verified_at,id`, [scope.institution]),
    db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,${studentName("$1", "u.id", "u.name")} AS name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role='student' AND NOT EXISTS (SELECT 1 FROM graduate_cohort_member g WHERE g.institution_id=$1 AND g.student_id=m.account_id)
      ORDER BY name,u.id LIMIT 300`, [scope.institution]),
  ]);
  return { graduates: graduates.rows.map(g => ({ ...g, outcomes: outcomes.rows.filter(o => o.student_id === g.student_id) })), candidates: candidates.rows };
}
