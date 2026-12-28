import type { PoolClient } from "pg";
import { z } from "zod";
import { recordDelegatedDecision, ruleFor } from "./approval-rules";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { countedPhrase, meetsMinimum, publishedMarksOf, type PublishedMarks } from "./published-marks";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// AD-014: the office posts scholarship schemes; a current student applies with a statement and NEXUS records an eligibility
// check against the student's college record. The office routes each application, with a note, to the principal, who awards
// or declines it with a reason. NEXUS records the request, the checks and the decision; it never decides and moves no money.
const unavailable = stale;
const today = `(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date`;
const active = (role: string, account = "$2") =>
  `SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=${account} AND role='${role}' AND ended_at IS NULL FOR SHARE`;

export type Check = { label: string; passed: boolean };
type SchemeRule = { min_semester: number; max_semester: number; min_marks_percent?: number | null };
const noMarks: PublishedMarks = { results: 0, courses: [], marks: 0, max: 0 };
/** Deterministic checks against the student's college record. Every check must pass for the application to show as eligible.
 * A marks minimum, when the scheme sets one, is checked against published marks only (lib/published-marks.ts). */
export function eligibility(record: { usn: string | null; semester: number | null }, scheme: SchemeRule, marks: PublishedMarks = noMarks): Check[] {
  const range = scheme.min_semester === scheme.max_semester ? `semester ${scheme.min_semester}` : `semesters ${scheme.min_semester} to ${scheme.max_semester}`;
  const checks = [
    { label: "University number on record", passed: !!record.usn },
    { label: "Semester on record", passed: record.semester !== null },
    { label: `In ${range}`, passed: record.semester !== null && record.semester >= scheme.min_semester && record.semester <= scheme.max_semester },
  ];
  if (scheme.min_marks_percent) checks.push({ label: `Published marks of at least ${scheme.min_marks_percent}% (${countedPhrase(marks)})`,
    passed: meetsMinimum(marks, scheme.min_marks_percent) });
  return checks;
}

async function runChecks(client: PoolClient, institution: string, student: string, scheme: SchemeRule) {
  const { rows: [record = { usn: null, semester: null }] } = await client.query<{ usn: string | null; semester: number | null }>(
    "SELECT usn,semester FROM person_detail WHERE institution_id=$1 AND account_id=$2", [institution, student]);
  const marks = scheme.min_marks_percent ? await publishedMarksOf(client, institution, student) : noMarks;
  const checks = eligibility(record, scheme, marks);
  return { checks, eligible: checks.every(c => c.passed) };
}

const schemeInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("post"), name: z.string().trim().min(1).max(160), sponsor: z.string().trim().min(1).max(160),
    summary: z.string().trim().min(1).max(1200), min_semester: z.coerce.number().int().min(1).max(10), max_semester: z.coerce.number().int().min(1).max(10),
    closes_on: z.iso.date(),
    // Optional: a blank field means no marks minimum.
    min_marks_percent: z.preprocess(v => v === "" || v === null ? undefined : v, z.coerce.number().int().min(1).max(100).optional()) }).refine(v => v.max_semester >= v.min_semester, { message: "semester range" }),
  z.object({ operation: z.literal("withdraw"), scheme: z.uuid() }),
]);
export function changeScheme(scope: Scope, raw: unknown) {
  const input = schemeInput.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    if (!(await client.query(active("admin"), [scope.institution, scope.account])).rowCount) throw unavailable();
    if (input.operation === "withdraw") {
      const { rowCount } = await client.query("UPDATE scholarship_scheme SET withdrawn_at=clock_timestamp() WHERE institution_id=$1 AND id=$2 AND withdrawn_at IS NULL",
        [scope.institution, input.scheme]);
      if (!rowCount) throw new WorkflowError("This scheme is already closed.");
      await audit(client, scope, input.scheme, "scholarship_scheme.withdrawn");
      return input.scheme;
    }
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO scholarship_scheme (institution_id,name,sponsor,summary,min_semester,max_semester,closes_on,posted_by,min_marks_percent)
      SELECT $1,$3,$4,$5,$6,$7,$8,$2,$9 WHERE $8::date >= ${today} RETURNING id`,
    [scope.institution, scope.account, input.name, input.sponsor, input.summary, input.min_semester, input.max_semester, input.closes_on, input.min_marks_percent ?? null]);
    if (!row) throw new WorkflowError("Choose a closing date that has not passed.");
    await audit(client, scope, row.id, "scholarship_scheme.posted");
    return row.id;
  });
}

const applyInput = z.object({ scheme: z.uuid(), statement: z.string().trim().min(1).max(2000) });
export function applyForScholarship(scope: Scope, raw: unknown) {
  const input = applyInput.parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    if (!(await client.query(active("student"), [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [scheme] } = await client.query<SchemeRule>(`SELECT min_semester,max_semester,min_marks_percent FROM scholarship_scheme
      WHERE institution_id=$1 AND id=$2 AND withdrawn_at IS NULL AND closes_on >= ${today} FOR SHARE`, [scope.institution, input.scheme]);
    if (!scheme) throw new WorkflowError("This scheme is not open for applications.");
    const { checks, eligible } = await runChecks(client, scope.institution, scope.account, scheme);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO scholarship_application (institution_id,scheme_id,student_id,statement,checks,eligible)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (institution_id,scheme_id,student_id) DO NOTHING RETURNING id`,
    [scope.institution, input.scheme, scope.account, input.statement, JSON.stringify(checks), eligible]);
    if (!row) throw new WorkflowError("You have already applied for this scheme.");
    await audit(client, scope, row.id, "scholarship_application.submitted");
    return row.id;
  });
}

const stepInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("withdraw"), application: z.uuid() }),
  z.object({ operation: z.literal("route"), application: z.uuid(), note: z.string().trim().min(1).max(500) }),
  z.object({ operation: z.literal("decide"), application: z.uuid(), decision: z.enum(["awarded", "declined"]), reason: z.string().trim().min(1).max(500) }),
]);
const stepRole = { withdraw: "student", route: "admin", decide: "principal" } as const;
const stepFrom = { withdraw: ["submitted", "routed"], route: ["submitted"], decide: ["routed"] };
/** Student withdraws their own application; the office routes it to the principal; the principal records the decision.
 * AD-016: a person holding a live scholarship-decision rule from the principal may also decide, never an application of
 * their own or one they routed, and the decision records the rule. */
export function advanceApplication(scope: Scope, raw: unknown) {
  const input = stepInput.parse(raw);
  const delegated = input.operation === "decide" && scope.role !== "principal";
  if (!delegated && scope.role !== stepRole[input.operation]) throw unavailable();
  return transaction(async client => {
    const rule = delegated ? await ruleFor(client, scope, "scholarship") : null;
    if (delegated ? !rule : !(await client.query(active(scope.role), [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [app] } = await client.query<SchemeRule & { student_id: string; state: string; routed_by: string | null }>(`SELECT a.student_id,a.state,a.routed_by,s.min_semester,s.max_semester,s.min_marks_percent
      FROM scholarship_application a JOIN scholarship_scheme s ON (s.institution_id,s.id)=(a.institution_id,a.scheme_id)
      WHERE a.institution_id=$1 AND a.id=$2 FOR UPDATE OF a`, [scope.institution, input.application]);
    if (!app || (input.operation === "withdraw" && app.student_id !== scope.account)) throw unavailable();
    if (rule && (app.student_id === scope.account || app.routed_by === scope.account)) throw unavailable();
    if (!stepFrom[input.operation].includes(app.state)) throw new WorkflowError("This application has already moved on. Refresh to see its current state.");
    if (input.operation === "withdraw") {
      await client.query("UPDATE scholarship_application SET state='withdrawn' WHERE institution_id=$1 AND id=$2", [scope.institution, input.application]);
    } else if (input.operation === "route") {
      // Re-run the check so the principal sees the record as it stands when routed, not as it was at submission.
      const { checks, eligible } = await runChecks(client, scope.institution, app.student_id, app);
      await client.query(`UPDATE scholarship_application SET state='routed',checks=$3,eligible=$4,routed_by=$5,routed_at=clock_timestamp(),route_note=$6
        WHERE institution_id=$1 AND id=$2`, [scope.institution, input.application, JSON.stringify(checks), eligible, scope.account, input.note]);
    } else {
      await client.query(`UPDATE scholarship_application SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5
        WHERE institution_id=$1 AND id=$2`, [scope.institution, input.application, input.decision, scope.account, input.reason]);
      if (rule) await recordDelegatedDecision(client, scope, rule, input.application, 0, input.decision, input.reason);
    }
    const action = input.operation === "decide" ? input.decision : input.operation === "route" ? "routed" : "withdrawn";
    await audit(client, scope, input.application, `scholarship_application.${action}`, undefined, app.student_id);
  });
}

export type Scheme = { id: string; name: string; sponsor: string; summary: string; min_semester: number; max_semester: number; min_marks_percent: number | null; closes_on: string;
  open: boolean; applications: number };
export type Application = { id: string; student_id: string; scheme_id: string; scheme: string; student: string; usn: string | null; statement: string; checks: Check[]; eligible: boolean;
  state: "submitted" | "routed" | "awarded" | "declined" | "withdrawn"; submitted_at: Date; route_note: string | null; routed_by: string | null;
  decided_by: string | null; decision_reason: string | null };

/** Students see open schemes; the office sees every scheme; the principal sees none here (only routed applications). */
export async function scholarshipSchemes(scope: Scope): Promise<Scheme[]> {
  if (scope.role !== "student" && scope.role !== "admin") return [];
  const visible = scope.role === "student" ? `s.withdrawn_at IS NULL AND s.closes_on >= ${today}` : "true";
  return (await db.query<Scheme>(`SELECT s.id,s.name,s.sponsor,s.summary,s.min_semester,s.max_semester,s.min_marks_percent,to_char(s.closes_on,'YYYY-MM-DD') AS closes_on,
      (s.withdrawn_at IS NULL AND s.closes_on >= ${today}) AS open,
      CASE WHEN $3='admin' THEN (SELECT count(*)::int FROM scholarship_application a WHERE (a.institution_id,a.scheme_id)=(s.institution_id,s.id) AND a.state<>'withdrawn') ELSE 0 END AS applications
    FROM scholarship_scheme s WHERE s.institution_id=$1 AND ${visible}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY (s.withdrawn_at IS NULL AND s.closes_on >= ${today}) DESC,s.closes_on,s.id LIMIT 60`, [scope.institution, scope.account, scope.role])).rows;
}

/** A student sees their own applications; the office sees all; the principal sees those routed to them and their decisions. */
export async function scholarshipApplications(scope: Scope): Promise<Application[]> {
  const visible = { student: "a.student_id=$2", admin: "true", principal: "a.routed_at IS NOT NULL AND a.state<>'withdrawn'" }[scope.role as string];
  if (!visible) return [];
  return (await db.query<Application>(`SELECT a.id,a.scheme_id,a.student_id,s.name AS scheme,${studentName("$1", "u.id", "u.name")} AS student,p.usn,a.statement,a.checks,a.eligible,a.state,a.submitted_at,a.route_note,
      r.name AS routed_by,d.name AS decided_by,a.decision_reason
    FROM scholarship_application a JOIN scholarship_scheme s ON (s.institution_id,s.id)=(a.institution_id,a.scheme_id)
    JOIN "user" u ON u.id=a.student_id LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(a.institution_id,a.student_id)
    LEFT JOIN "user" r ON r.id=a.routed_by LEFT JOIN "user" d ON d.id=a.decided_by
    WHERE a.institution_id=$1 AND ${visible}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY array_position(ARRAY['routed','submitted','awarded','declined','withdrawn'],a.state),a.submitted_at DESC LIMIT 200`,
  [scope.institution, scope.account, scope.role])).rows;
}
