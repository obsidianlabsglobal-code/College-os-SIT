import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { measurableOffering } from "./course-delivery";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// DH-012 / DH-013 / FC-014 / SA-019: outcome-based evidence.
// Attainment rule (stated on every screen that shows it): a student attains a course outcome when their published marks on the
// assessments tagged with it total at least 60% of the available marks. Level 3 when at least 70% of assessed students attain it,
// 2 at 60%, 1 at 50%, otherwise 0. A programme outcome's level is the mapping-weighted mean of its course outcome levels.
export const ATTAIN_PERCENT = 60;
const unavailable = stale;
const text = (max: number) => z.string().trim().min(1).max(max);

async function holds(client: PoolClient, scope: Scope, role: Scope["role"]) {
  return scope.role === role && !!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount;
}
/** A current teacher of any offering of the course. */
const teachesCourse = (course: string) => `EXISTS (SELECT 1 FROM offering xo JOIN roster xr ON (xr.institution_id,xr.offering_id)=(xo.institution_id,xo.id)
  WHERE xo.institution_id=$1 AND xo.course_id=${course} AND xr.account_id=$2 AND xr.role='faculty' AND xr.ended_at IS NULL)`;
const headsCourse = (course: string) => `EXISTS (SELECT 1 FROM course hc JOIN membership hm ON hm.institution_id=hc.institution_id AND hm.department_id=hc.department_id
  WHERE hc.institution_id=$1 AND hc.id=${course} AND hm.account_id=$2 AND hm.role='hod' AND hm.ended_at IS NULL)`;

export function addProgrammeOutcome(scope: Scope, raw: unknown) {
  const input = z.object({ code: z.string().trim().regex(/^PS?O[0-9]{1,2}$/), statement: text(500) }).parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "admin"))) throw unavailable();
    try {
      const { rows: [row] } = await client.query<{ id: string }>("INSERT INTO programme_outcome (institution_id,code,statement,created_by) VALUES ($1,$2,$3,$4) RETURNING id",
        [scope.institution, input.code, input.statement, scope.account]);
      await audit(client, scope, row.id, "outcome.programme_added");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("That code already exists.");
      throw error;
    }
  });
}

const proposeInput = z.object({ course: z.uuid(), code: z.string().trim().regex(/^CO[0-9]{1,2}$/), statement: text(500),
  mapping: z.array(z.object({ outcome: z.uuid(), level: z.coerce.number().int().min(1).max(3) })).min(1).max(20) });
/** DH-012: a current teacher of the course proposes a course outcome with its programme outcome mapping. */
export function proposeCourseOutcome(scope: Scope, raw: unknown) {
  const input = proposeInput.parse(raw);
  if (new Set(input.mapping.map(m => m.outcome)).size !== input.mapping.length) throw new WorkflowError("Map each programme outcome once.");
  return transaction(async client => {
    if (!(await holds(client, scope, "faculty"))) throw unavailable();
    const { rows: [{ ok }] } = await client.query<{ ok: boolean }>(`SELECT ${teachesCourse("$3")} AS ok`, [scope.institution, scope.account, input.course]);
    if (!ok) throw new WorkflowError("You can propose outcomes only for a course you currently teach.");
    const { rowCount } = await client.query("SELECT 1 FROM programme_outcome WHERE institution_id=$1 AND id=ANY($2)", [scope.institution, input.mapping.map(m => m.outcome)]);
    if (rowCount !== input.mapping.length) throw new WorkflowError("Choose programme outcomes defined by the office.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>("INSERT INTO course_outcome (institution_id,course_id,code,statement,proposed_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
        [scope.institution, input.course, input.code, input.statement, scope.account]);
      for (const m of input.mapping) await client.query("INSERT INTO outcome_mapping (institution_id,course_outcome_id,programme_outcome_id,level) VALUES ($1,$2,$3,$4)",
        [scope.institution, row.id, m.outcome, m.level]);
      await audit(client, scope, row.id, "outcome.course_proposed");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This course already has an outcome with that code.");
      throw error;
    }
  });
}

/** DH-013: the head of the course's department approves or returns a proposal with a reason. */
export function decideCourseOutcome(scope: Scope, raw: unknown) {
  const input = z.object({ outcome: z.uuid(), decision: z.enum(["approved", "returned"]), reason: text(500) }).parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "hod"))) throw unavailable();
    const { rows: [o] } = await client.query<{ state: string; heads: boolean }>(`SELECT k.state,${headsCourse("k.course_id")} AS heads FROM course_outcome k
      WHERE k.institution_id=$1 AND k.id=$3 FOR UPDATE`, [scope.institution, scope.account, input.outcome]);
    if (!o || !o.heads) throw unavailable();
    if (o.state !== "proposed") throw new WorkflowError("This outcome is already decided.");
    await client.query("UPDATE course_outcome SET state=$3,decided_by=$4,reason=$5 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.outcome, input.decision, scope.account, input.reason]);
    await audit(client, scope, input.outcome, `outcome.course_${input.decision}`);
  });
}

/** FC-014: a current teacher of the assessment's offering tags it with approved outcomes of that course (or clears one). */
export function tagAssessment(scope: Scope, raw: unknown) {
  const input = z.object({ assignment: z.uuid(), outcome: z.uuid(), tagged: z.boolean() }).parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "faculty"))) throw unavailable();
    const { rowCount } = await client.query(`SELECT 1 FROM assignment a JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
      JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
      JOIN course_outcome k ON k.institution_id=o.institution_id AND k.course_id=o.course_id AND k.id=$4 AND k.state='approved'
      WHERE a.institution_id=$1 AND a.id=$3`, [scope.institution, scope.account, input.assignment, input.outcome]);
    if (!rowCount) throw new WorkflowError("Choose an approved outcome of this course for an assessment you teach.");
    if (input.tagged) await client.query("INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [scope.institution, input.assignment, input.outcome, scope.account]);
    else await client.query("DELETE FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=$2 AND course_outcome_id=$3", [scope.institution, input.assignment, input.outcome]);
    await audit(client, scope, input.assignment, input.tagged ? "outcome.assessment_tagged" : "outcome.assessment_untagged");
  });
}

export type CourseOutcome = { id: string; course_id: string; course: string; code: string; statement: string; state: string; reason: string | null;
  proposer: string; mapping: { code: string; level: number }[]; can_decide: boolean };
/** Outcomes of courses the reader teaches (faculty), heads (HOD), or all (admin, principal). */
export async function courseOutcomes(scope: Scope) {
  return (await db.query<CourseOutcome>(`SELECT k.id,k.course_id,c.name AS course,k.code,k.statement,k.state,k.reason,pu.name AS proposer,
      coalesce((SELECT json_agg(json_build_object('code',p.code,'level',m.level) ORDER BY p.code) FROM outcome_mapping m
        JOIN programme_outcome p ON (p.institution_id,p.id)=(m.institution_id,m.programme_outcome_id) WHERE (m.institution_id,m.course_outcome_id)=(k.institution_id,k.id)),'[]') AS mapping,
      ($3='hod' AND ${headsCourse("k.course_id")}) AS can_decide
    FROM course_outcome k JOIN course c ON (c.institution_id,c.id)=(k.institution_id,k.course_id) JOIN "user" pu ON pu.id=k.proposed_by
    WHERE k.institution_id=$1 AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
      AND ($3 IN ('admin','principal') OR ($3='faculty' AND ${teachesCourse("k.course_id")}) OR ($3='hod' AND ${headsCourse("k.course_id")}))
    ORDER BY c.name,k.code,k.state`, [scope.institution, scope.account, scope.role])).rows;
}

export async function programmeOutcomes(scope: Scope) {
  return (await db.query<{ id: string; code: string; statement: string }>(`SELECT p.id,p.code,p.statement FROM programme_outcome p WHERE p.institution_id=$1
    AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL) ORDER BY p.code`,
  [scope.institution, scope.account, scope.role])).rows;
}

// Per student and approved outcome in an offering: published marks over available marks on tagged assessments.
const evidence = (offering: string) => `SELECT o.id AS offering_id,k.id AS outcome_id,k.code,k.statement,s.student_id,
    sum(g.marks)::float8 AS marks,sum(a.max_marks)::float8 AS available
  FROM offering o JOIN course_outcome k ON k.institution_id=o.institution_id AND k.course_id=o.course_id AND k.state='approved'
  JOIN assessment_outcome t ON (t.institution_id,t.course_outcome_id)=(k.institution_id,k.id)
  JOIN assignment a ON (a.institution_id,a.id)=(t.institution_id,t.assignment_id) AND a.offering_id=o.id
  JOIN submission s ON (s.institution_id,s.assignment_id)=(a.institution_id,a.id)
  JOIN LATERAL (SELECT g.marks FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NOT NULL ORDER BY g.revision DESC LIMIT 1) g ON true
  WHERE o.institution_id=$1 AND o.id=${offering}
  GROUP BY o.id,k.id,k.code,k.statement,s.student_id`;

export type Attainment = { outcome_id: string; code: string; statement: string; assessed: number; attained: number; percent: number; level: number };
/** FC-014 / DH-013: per approved outcome of an offering — for its current teachers, the course's HOD, and the principal. */
export async function offeringAttainment(scope: Scope, offering: string) {
  const id = z.uuid().parse(offering);
  const { rows: [{ ok }] } = await db.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM offering o
      JOIN membership me ON me.institution_id=o.institution_id AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL
      WHERE o.institution_id=$1 AND o.id=$4 AND ($3='principal'
        OR ($3='faculty' AND EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL))
        OR ($3='hod' AND ${headsCourse("o.course_id")}))) AS ok`, [scope.institution, scope.account, scope.role, id]);
  if (!ok) return null;
  return (await db.query<Attainment>(`WITH e AS (${evidence("$2")})
    SELECT outcome_id,code,statement,count(*)::int AS assessed,count(*) FILTER (WHERE marks >= available*${ATTAIN_PERCENT}/100.0)::int AS attained,
      round(100.0*count(*) FILTER (WHERE marks >= available*${ATTAIN_PERCENT}/100.0)/count(*))::int AS percent,
      CASE WHEN 100.0*count(*) FILTER (WHERE marks >= available*${ATTAIN_PERCENT}/100.0)/count(*) >= 70 THEN 3
           WHEN 100.0*count(*) FILTER (WHERE marks >= available*${ATTAIN_PERCENT}/100.0)/count(*) >= 60 THEN 2
           WHEN 100.0*count(*) FILTER (WHERE marks >= available*${ATTAIN_PERCENT}/100.0)/count(*) >= 50 THEN 1 ELSE 0 END AS level
    FROM e GROUP BY outcome_id,code,statement ORDER BY code`, [scope.institution, id])).rows;
}

/** DH-013: programme outcome levels for an offering, weighted by mapping level. */
export async function programmeAttainment(scope: Scope, offering: string) {
  const rows = await offeringAttainment(scope, offering);
  if (!rows) return null;
  if (!rows.length) return [];
  const { rows: maps } = await db.query<{ course_outcome_id: string; code: string; level: number }>(`SELECT m.course_outcome_id,p.code,m.level FROM outcome_mapping m
    JOIN programme_outcome p ON (p.institution_id,p.id)=(m.institution_id,m.programme_outcome_id) WHERE m.institution_id=$1 AND m.course_outcome_id=ANY($2)`,
  [scope.institution, rows.map(r => r.outcome_id)]);
  const totals = new Map<string, { weighted: number; weight: number }>();
  for (const m of maps) {
    const t = totals.get(m.code) ?? { weighted: 0, weight: 0 };
    t.weighted += m.level * rows.find(r => r.outcome_id === m.course_outcome_id)!.level;
    t.weight += m.level;
    totals.set(m.code, t);
  }
  return [...totals].map(([code, t]) => ({ code, level: Math.round((t.weighted / t.weight) * 100) / 100 })).sort((a, b) => a.code.localeCompare(b.code));
}

/** SA-019: a student's own evidence per outcome, across their current offerings. */
export async function myOutcomeEvidence(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<{ course: string; code: string; statement: string; percent: number; attained: boolean }>(`SELECT c.name AS course,e.code,e.statement,
      round(100*e.marks/e.available)::int AS percent,(e.marks >= e.available*${ATTAIN_PERCENT}/100.0) AS attained
    FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    CROSS JOIN LATERAL (${evidence("r.offering_id")}) e
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND e.student_id=$2
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY c.name,e.code`, [scope.institution, scope.account])).rows;
}

/** Offerings the reader can see attainment for, and assessments a teacher can tag. */
export async function outcomeChoices(scope: Scope) {
  const offerings = (await db.query<{ id: string; label: string; course_id: string }>(`SELECT o.id,c.name||' · '||s.name AS label,o.course_id FROM offering o
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE o.institution_id=$1 AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
      AND ($3='principal' OR ($3='faculty' AND EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL))
        OR ($3='hod' AND ${headsCourse("o.course_id")}))
    ORDER BY 2`, [scope.institution, scope.account, scope.role])).rows;
  const assessments = scope.role !== "faculty" ? [] : (await db.query<{ id: string; title: string; offering_id: string; course_id: string; tags: string[] }>(`SELECT a.id,a.title,a.offering_id,o.course_id,
      coalesce((SELECT array_agg(t.course_outcome_id::text) FROM assessment_outcome t WHERE (t.institution_id,t.assignment_id)=(a.institution_id,a.id)),'{}') AS tags
    FROM assignment a JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
    JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
    WHERE a.institution_id=$1 ORDER BY a.deadline DESC LIMIT 60`, [scope.institution, scope.account])).rows;
  return { offerings, assessments };
}

// DH-013: corrective actions on outcomes that need support (level below 2). The course's HOD raises one as a department
// improvement action owned by a current teacher of the offering or the HOD; the owner reports progress and closes it on /improvement.
const correctiveInput = z.object({ offering: z.uuid(), outcome: z.uuid(), title: text(160), measure: text(500), owner: z.string().min(1).max(100), due: z.iso.date() });
export async function raiseCorrectiveAction(scope: Scope, raw: unknown) {
  const input = correctiveInput.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  const row = (await offeringAttainment(scope, input.offering))?.find(r => r.outcome_id === input.outcome);
  if (!row) throw new WorkflowError("Choose an outcome with attainment evidence in a course your department offers.");
  if (row.level >= 2) throw new WorkflowError("This outcome meets the attainment target; corrective actions are for outcomes that need support.");
  return transaction(async client => {
    if (!(await holds(client, scope, "hod"))) throw unavailable();
    const { rows: [action] } = await client.query<{ id: string }>(`INSERT INTO improvement_action (institution_id,department_id,title,measure,owner_id,due_on,created_by)
      SELECT $1,c.department_id,$4,$5,$6,$7,$2 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN institution i ON i.id=o.institution_id
      WHERE o.institution_id=$1 AND o.id=$3 AND ${headsCourse("o.course_id")} AND $7::date >= (clock_timestamp() AT TIME ZONE i.timezone)::date
        AND ($6=$2 OR EXISTS (SELECT 1 FROM roster r JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
          WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.account_id=$6 AND r.role='faculty' AND r.ended_at IS NULL))
      RETURNING id`, [scope.institution, scope.account, input.offering, input.title, input.measure, input.owner, input.due]);
    if (!action) throw new WorkflowError("Choose a teacher of this course (or yourself) and a due date from today onward.");
    await client.query("INSERT INTO outcome_corrective_action (institution_id,action_id,offering_id,course_outcome_id,level_raised,percent_raised) VALUES ($1,$2,$3,$4,$5,$6)",
      [scope.institution, action.id, input.offering, input.outcome, row.level, row.percent]);
    await audit(client, scope, action.id, "improvement.created", 1, input.owner);
    return action.id;
  });
}

export type CorrectiveAction = { id: string; outcome_id: string; code: string; title: string; measure: string; owner: string; due_on: string;
  state: "open" | "done" | "dropped"; progress: number; overdue: boolean; level_raised: number; percent_raised: number };
/** DH-013: corrective actions on an offering's outcomes, for the same readers as its attainment. */
export async function correctiveActions(scope: Scope, offering: string) {
  if (!(await offeringAttainment(scope, offering))) return null;
  return (await db.query<CorrectiveAction>(`SELECT a.id,k.id AS outcome_id,k.code,a.title,a.measure,u.name AS owner,to_char(a.due_on,'YYYY-MM-DD') AS due_on,a.state,a.progress,
      (a.state='open' AND a.due_on < (clock_timestamp() AT TIME ZONE i.timezone)::date) AS overdue,x.level_raised,x.percent_raised
    FROM outcome_corrective_action x JOIN improvement_action a ON (a.institution_id,a.id)=(x.institution_id,x.action_id)
    JOIN course_outcome k ON (k.institution_id,k.id)=(x.institution_id,x.course_outcome_id) JOIN "user" u ON u.id=a.owner_id JOIN institution i ON i.id=a.institution_id
    WHERE x.institution_id=$1 AND x.offering_id=$2 ORDER BY (a.state='open') DESC,k.code,a.due_on`, [scope.institution, offering])).rows;
}

/** Who the HOD may make owner of a corrective action on the offering: its current teachers and the HOD. */
export async function correctiveOwners(scope: Scope, offering: string) {
  if (scope.role !== "hod" || !(await offeringAttainment(scope, offering))) return [];
  return (await db.query<{ id: string; name: string }>(`SELECT u.id,u.name FROM "user" u WHERE u.id=$2
    OR u.id IN (SELECT r.account_id FROM roster r JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
      WHERE r.institution_id=$1 AND r.offering_id=$3 AND r.role='faculty' AND r.ended_at IS NULL) ORDER BY u.id=$2,u.name`, [scope.institution, scope.account, offering])).rows;
}

const windowInput = z.array(z.object({ group: z.string().min(1).max(40), offering: z.uuid(), student: z.string().min(1).max(100).nullable(),
  from: z.date().nullable(), until: z.date().nullable() }).strict()).max(5000);
export type WindowAttainment = { group: string; assessed: number; attained: number; students: number };
/**
 * Invention lab (INV-003, INV-013): attainment under the rule above, counted per group of windows. A window is one offering
 * the caller may measure, optionally one student, and the tagged assessments due in [from, until). Returns counts of
 * student-outcome pairs assessed and attained, and of distinct students; no one is named.
 */
export async function outcomeAttainmentWindows(scope: Scope, raw: unknown): Promise<WindowAttainment[]> {
  const windows = windowInput.parse(raw);
  if (!windows.length) return [];
  return (await db.query<WindowAttainment>(`WITH w AS (SELECT * FROM unnest($4::text[],$5::uuid[],$6::text[],$7::timestamptz[],$8::timestamptz[])
      AS w(grp,offering,student,since,until)),
    e AS (SELECT w.grp,o.id AS offering_id,s.student_id,k.id AS outcome_id,sum(g.marks)::float8 AS marks,sum(a.max_marks)::float8 AS available
      FROM w JOIN offering o ON o.institution_id=$1 AND o.id=w.offering
      JOIN course_outcome k ON k.institution_id=o.institution_id AND k.course_id=o.course_id AND k.state='approved'
      JOIN assessment_outcome t ON (t.institution_id,t.course_outcome_id)=(k.institution_id,k.id)
      JOIN assignment a ON (a.institution_id,a.id)=(t.institution_id,t.assignment_id) AND a.offering_id=o.id
        AND (w.since IS NULL OR a.deadline >= w.since) AND (w.until IS NULL OR a.deadline < w.until)
      JOIN submission s ON (s.institution_id,s.assignment_id)=(a.institution_id,a.id) AND (w.student IS NULL OR s.student_id=w.student)
      JOIN LATERAL (SELECT g.marks FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NOT NULL
        ORDER BY g.revision DESC LIMIT 1) g ON true
      WHERE ${measurableOffering("o")}
      GROUP BY w.grp,o.id,s.student_id,k.id)
    SELECT grp AS "group",count(*)::int AS assessed,count(*) FILTER (WHERE marks >= available*${ATTAIN_PERCENT}/100.0)::int AS attained,
      count(DISTINCT (offering_id,student_id))::int AS students
    FROM e GROUP BY grp ORDER BY grp`, [scope.institution, scope.account, scope.role, windows.map(w => w.group), windows.map(w => w.offering),
    windows.map(w => w.student), windows.map(w => w.from), windows.map(w => w.until)])).rows;
}

// ---- Innovation lab link counts (INV-001, INV-014) ----
// Shared fragments for aggregate link readers in other domain files. Parameters: $1 institution, $2 caller, $3 caller role,
// $4 department filter (null for the whole institution), $5 opted-in student accounts. Readers return counts only.
export type LinkReach = { reached: number; relevant: number; verified: number };
export type LinkCounts = { participants: number; verified: number; keyword: LinkReach; graph: LinkReach; chain: LinkReach; directory: LinkReach };
const ways = ["keyword", "graph", "chain", "directory"] as const;

/** An active admin or principal, or the active head of the filtered department. */
export async function labReaderAllowed(scope: Scope, department: string | null) {
  if (!["admin", "principal", "hod"].includes(scope.role) || (scope.role === "hod" && !department)) return false;
  const { rows: [row] } = await db.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2
    AND me.role=$3 AND me.ended_at IS NULL AND ($3 IN ('admin','principal') OR ($3='hod' AND me.department_id=$4::uuid))) AS ok`,
  [scope.institution, scope.account, scope.role, department]);
  return row.ok;
}
/** Departments of a student's current courses. */
export const courseDepartments = (student: string) => `SELECT cdc.department_id FROM roster cdr
  JOIN offering cdo ON (cdo.institution_id,cdo.id)=(cdr.institution_id,cdr.offering_id) JOIN course cdc ON (cdc.institution_id,cdc.id)=(cdo.institution_id,cdo.course_id)
  WHERE cdr.institution_id=$1 AND cdr.account_id=${student} AND cdr.role='student' AND cdr.ended_at IS NULL`;
/** Opted-in accounts that are current students, and in the filtered department when one is given. */
export const participantStudents = `SELECT DISTINCT x.account AS student FROM unnest($5::text[]) x(account)
  JOIN membership pm ON pm.institution_id=$1 AND pm.account_id=x.account AND pm.role='student' AND pm.ended_at IS NULL
  WHERE ($4::uuid IS NULL OR $4::uuid IN (${courseDepartments("x.account")}))
    AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)`;
// Approved course outcomes a student attained on a current offering (the attainment rule above).
const attained = (student: string) => `SELECT atc.department_id,atk.statement FROM roster atr
  JOIN offering ato ON (ato.institution_id,ato.id)=(atr.institution_id,atr.offering_id) JOIN course atc ON (atc.institution_id,atc.id)=(ato.institution_id,ato.course_id)
  JOIN course_outcome atk ON atk.institution_id=ato.institution_id AND atk.course_id=ato.course_id AND atk.state='approved'
  JOIN assessment_outcome att ON (att.institution_id,att.course_outcome_id)=(atk.institution_id,atk.id)
  JOIN assignment ata ON (ata.institution_id,ata.id)=(att.institution_id,att.assignment_id) AND ata.offering_id=ato.id
  JOIN submission ats ON (ats.institution_id,ats.assignment_id)=(ata.institution_id,ata.id) AND ats.student_id=atr.account_id
  JOIN LATERAL (SELECT g.marks FROM grade g WHERE (g.institution_id,g.submission_id)=(ats.institution_id,ats.id) AND g.published_at IS NOT NULL
    ORDER BY g.revision DESC LIMIT 1) atg ON true
  WHERE atr.institution_id=$1 AND atr.account_id=${student} AND atr.role='student' AND atr.ended_at IS NULL
  GROUP BY atc.department_id,atk.id,atk.statement HAVING sum(atg.marks) >= sum(ata.max_marks)*${ATTAIN_PERCENT}/100.0`;
export const attainedDepartments = (student: string) => `SELECT ad.department_id FROM (${attained(student)}) ad`;
/** Words of five or more letters from the statements of outcomes the student attained (the shared skill link). */
export const attainedWords = (student: string) => `SELECT DISTINCT aw FROM (${attained(student)}) aws,
  regexp_split_to_table(lower(aws.statement),'[^[:alnum:]]+') aw WHERE length(aw) >= 5`;
/** Whether any word from the word list starts a word in the text (the whole-word prefix rule of universal search). */
export const mentions = (words: string, text: string) => `EXISTS (SELECT 1 FROM (${words}) mw(w)
  WHERE position(' '||mw.w IN ' '||regexp_replace(lower(${text}),'[^[:alnum:]]+',' ','g')||' ')>0)`;
/** Wraps a pairs query (columns: keyword, graph, chain, directory, relevant, verified booleans, one row per student and target). */
export const linkCountsQuery = (pairs: string) => `WITH students AS (${participantStudents}), pairs AS (${pairs})
  SELECT (SELECT count(*) FROM students)::int AS participants,count(*) FILTER (WHERE verified)::int AS verified,
  ${ways.map(way => `count(*) FILTER (WHERE ${way})::int AS ${way}_reached,count(*) FILTER (WHERE ${way} AND relevant)::int AS ${way}_relevant,
  count(*) FILTER (WHERE ${way} AND verified)::int AS ${way}_verified`).join(",")} FROM pairs`;
export function toLinkCounts(row: Record<string, number>): LinkCounts {
  const reach = (way: string) => ({ reached: row[`${way}_reached`], relevant: row[`${way}_relevant`], verified: row[`${way}_verified`] });
  return { participants: row.participants, verified: row.verified, keyword: reach("keyword"), graph: reach("graph"), chain: reach("chain"), directory: reach("directory") };
}

/** PL-012 / PL-013: the same evidence as myOutcomeEvidence, with the offering and outcome it belongs to. */
export async function myOutcomeEvidenceDetail(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<{ offering_id: string; outcome_id: string; course: string; code: string; statement: string; percent: number; attained: boolean }>(`SELECT
      e.offering_id,e.outcome_id,c.name AS course,e.code,e.statement,round(100*e.marks/e.available)::int AS percent,(e.marks >= e.available*${ATTAIN_PERCENT}/100.0) AS attained
    FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    CROSS JOIN LATERAL (${evidence("r.offering_id")}) e
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND e.student_id=$2
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY c.name,e.code`, [scope.institution, scope.account])).rows;
}
