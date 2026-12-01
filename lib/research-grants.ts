import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { viewerLocale } from "./locale-format";

// CR-034 (db/221): the office records funding calls; a teacher drafts an application against an open call with a budget;
// the department head, then the principal, approve it or return it with a note; the office records the funder's decision.
// Every step is kept. Amounts are whole rupees on screen and integer paise in the database. Nothing is sent and no money moves.
const unavailable = () => new WorkflowError("This grant action is unavailable.");
const stale = () => new WorkflowError("This application changed. Refresh before trying again.");
const today = "(clock_timestamp() AT TIME ZONE i.timezone)::date";
const teachesIn = (department: string) => `EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
  WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL AND c.department_id=${department})`;
const holds = (role: string, department?: string) => `EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=$1 AND hm.account_id=$2
  AND hm.role='${role}' AND hm.ended_at IS NULL${department ? ` AND hm.department_id=${department}` : ""})`;
/** Which applications each role may read ($1 institution, $2 account, a the application). */
const readable: Partial<Record<Scope["role"], string>> = {
  faculty: `a.applicant_id=$2 AND ${holds("faculty")}`,
  hod: `${holds("hod", "a.department_id")} AND EXISTS (SELECT 1 FROM grant_step s WHERE (s.institution_id,s.application_id)=(a.institution_id,a.id) AND s.action='submitted')`,
  principal: `${holds("principal")} AND EXISTS (SELECT 1 FROM grant_step s WHERE (s.institution_id,s.application_id)=(a.institution_id,a.id) AND s.action='hod_approved')`,
  admin: `${holds("admin")} AND a.state IN ('approved','awarded','not_awarded')`,
};

export const categories = { equipment: "Equipment", consumables: "Consumables", travel: "Travel", personnel: "Project staff", other: "Other" } as const;
export const stateLabels = { draft: "Draft", hod_review: "With the department head", principal_review: "With the principal",
  approved: "Approved inside the college", awarded: "Awarded by the funder", not_awarded: "Not awarded by the funder", withdrawn: "Withdrawn" } as const;
export const stepLabels = { submitted: "Sent for approval", hod_approved: "Department head approved", hod_returned: "Department head returned it",
  principal_approved: "Principal approved", principal_returned: "Principal returned it", awarded: "Funder awarded it", not_awarded: "Funder did not award it",
  withdrawn: "Withdrawn by the applicant" } as const;
/** Whole rupees from integer paise, in the Indian grouping, for example ₹1,25,000. */
export const rupees = (paise: number) => `₹${Math.round(paise / 100).toLocaleString(viewerLocale())}`;

export type GrantCall = { id: string; funder: string; title: string; closes_on: string; max_paise: number; open: boolean };
export async function grantCalls(scope: Scope) {
  if (!["faculty", "hod", "principal", "admin"].includes(scope.role)) return [];
  return (await db.query<GrantCall>(`SELECT g.id,g.funder,g.title,to_char(g.closes_on,'YYYY-MM-DD') AS closes_on,g.max_paise::float8 AS max_paise,
      g.closes_on >= ${today} AS open
    FROM grant_call g JOIN institution i ON i.id=g.institution_id
    WHERE g.institution_id=$1 AND g.withdrawn_at IS NULL AND g.closes_on >= ${today} - 90 AND ${holds(scope.role)}
    ORDER BY g.closes_on,g.id LIMIT 100`, [scope.institution, scope.account])).rows;
}

const rupeeAmount = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^[1-9]\d{0,9}$/, "Enter whole rupees."))
  .transform(value => Number(value) * 100);
const callInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), funder: z.string().trim().min(1).max(140), title: z.string().trim().min(1).max(160),
    closes: z.iso.date(), max: rupeeAmount }),
  z.object({ operation: z.literal("withdraw"), call: z.uuid() }),
]);
export async function changeGrantCall(scope: Scope, raw: unknown) {
  const input = callInput.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    let id: string;
    if (input.operation === "create") {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO grant_call (institution_id,funder,title,closes_on,max_paise,created_by)
        SELECT i.id,$3,$4,$5,$6,$2 FROM institution i WHERE i.id=$1 AND $5::date >= ${today} AND ${holds("admin")} RETURNING id`,
      [scope.institution, scope.account, input.funder, input.title, input.closes, input.max]);
      if (!row) throw new WorkflowError("Choose a closing date that has not passed.");
      id = row.id;
    } else {
      const { rowCount } = await client.query(`UPDATE grant_call SET withdrawn_at=clock_timestamp() WHERE institution_id=$1 AND id=$3
        AND withdrawn_at IS NULL AND ${holds("admin")}`, [scope.institution, scope.account, input.call]);
      if (!rowCount) throw unavailable();
      id = input.call;
    }
    await audit(client, scope, id, `grant.call_${input.operation === "create" ? "recorded" : "withdrawn"}`);
    return id;
  });
}

export type GrantApplication = { id: string; call_id: string; call: string; funder: string; closes_on: string; max_paise: number; department: string;
  applicant: string; mine: boolean; title: string; summary: string; state: keyof typeof stateLabels; revision: number; awarded_paise: number | null;
  total_paise: number; lines: { line: number; category: keyof typeof categories; description: string; amount_paise: number }[];
  steps: { seq: number; action: keyof typeof stepLabels; actor: string; note: string | null; at: Date }[] };
export async function grantApplications(scope: Scope) {
  const where = readable[scope.role];
  if (!where) return [];
  return (await db.query<GrantApplication>(`SELECT a.id,a.call_id,g.title AS call,g.funder,to_char(g.closes_on,'YYYY-MM-DD') AS closes_on,g.max_paise::float8 AS max_paise,
      d.name AS department,u.name AS applicant,a.applicant_id=$2 AS mine,a.title,a.summary,a.state,a.revision,a.awarded_paise::float8 AS awarded_paise,
      coalesce((SELECT sum(l.amount_paise) FROM grant_budget_line l WHERE (l.institution_id,l.application_id)=(a.institution_id,a.id)),0)::float8 AS total_paise,
      coalesce((SELECT json_agg(json_build_object('line',l.line,'category',l.category,'description',l.description,'amount_paise',l.amount_paise::float8) ORDER BY l.line)
        FROM grant_budget_line l WHERE (l.institution_id,l.application_id)=(a.institution_id,a.id)),'[]') AS lines,
      coalesce((SELECT json_agg(json_build_object('seq',s.seq,'action',s.action,'actor',x.name,'note',s.note,'at',s.at) ORDER BY s.seq)
        FROM grant_step s JOIN "user" x ON x.id=s.actor_id WHERE (s.institution_id,s.application_id)=(a.institution_id,a.id)),'[]') AS steps
    FROM grant_application a JOIN grant_call g ON (g.institution_id,g.id)=(a.institution_id,a.call_id)
    JOIN department d ON (d.institution_id,d.id)=(a.institution_id,a.department_id) JOIN "user" u ON u.id=a.applicant_id
    WHERE a.institution_id=$1 AND ${where}
    ORDER BY CASE a.state WHEN 'hod_review' THEN 0 WHEN 'principal_review' THEN 0 WHEN 'approved' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END,a.created_at DESC,a.id
    LIMIT 100`, [scope.institution, scope.account])).rows;
}

const application = z.uuid();
const expected = z.coerce.number().int().positive();
const note = z.string().trim().min(1).max(1000);
const changeInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), call: z.uuid(), department: z.uuid(), title: z.string().trim().min(1).max(200), summary: z.string().trim().min(1).max(3000) }),
  z.object({ operation: z.literal("edit"), application, expected, title: z.string().trim().min(1).max(200), summary: z.string().trim().min(1).max(3000) }),
  z.object({ operation: z.literal("add-line"), application, expected, category: z.enum(Object.keys(categories) as [keyof typeof categories]),
    description: z.string().trim().min(1).max(200), amount: rupeeAmount }),
  z.object({ operation: z.literal("remove-line"), application, expected, line: z.coerce.number().int().min(1).max(1000) }),
  z.object({ operation: z.literal("submit"), application, expected }),
  z.object({ operation: z.literal("withdraw"), application, expected }),
  z.object({ operation: z.literal("approve"), application, expected, note: note.optional() }),
  z.object({ operation: z.literal("return"), application, expected, note }),
  z.object({ operation: z.literal("award"), application, expected, note, amount: rupeeAmount }),
  z.object({ operation: z.literal("not-award"), application, expected, note }),
]);
type Change = z.infer<typeof changeInput>;

// Who may take each step, and from which state to which.
const moves: Record<string, { role: Scope["role"]; from: string[]; to: string; step: keyof typeof stepLabels } | undefined> = {
  "submit:faculty": { role: "faculty", from: ["draft"], to: "hod_review", step: "submitted" },
  "withdraw:faculty": { role: "faculty", from: ["draft", "hod_review", "principal_review", "approved"], to: "withdrawn", step: "withdrawn" },
  "approve:hod": { role: "hod", from: ["hod_review"], to: "principal_review", step: "hod_approved" },
  "return:hod": { role: "hod", from: ["hod_review"], to: "draft", step: "hod_returned" },
  "approve:principal": { role: "principal", from: ["principal_review"], to: "approved", step: "principal_approved" },
  "return:principal": { role: "principal", from: ["principal_review"], to: "draft", step: "principal_returned" },
  "award:admin": { role: "admin", from: ["approved"], to: "awarded", step: "awarded" },
  "not-award:admin": { role: "admin", from: ["approved"], to: "not_awarded", step: "not_awarded" },
};
// Writers per role: the applicant; the department head of its department (never their own application); the principal; the office.
const writable: Partial<Record<Scope["role"], string>> = {
  faculty: `a.applicant_id=$2 AND ${teachesIn("a.department_id")}`,
  hod: `a.applicant_id<>$2 AND ${holds("hod", "a.department_id")}`,
  principal: `a.applicant_id<>$2 AND ${holds("principal")}`,
  admin: `a.applicant_id<>$2 AND ${holds("admin")}`,
};

export async function changeGrant(scope: Scope, raw: unknown) {
  const input: Change = changeInput.parse(raw);
  return transaction(async client => {
    if (input.operation === "create") {
      if (scope.role !== "faculty") throw unavailable();
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO grant_application (institution_id,call_id,department_id,applicant_id,title,summary)
        SELECT g.institution_id,g.id,$4,$2,$5,$6 FROM grant_call g JOIN institution i ON i.id=g.institution_id
        WHERE g.institution_id=$1 AND g.id=$3 AND g.withdrawn_at IS NULL AND g.closes_on >= ${today} AND ${teachesIn("$4::uuid")} RETURNING id`,
      [scope.institution, scope.account, input.call, input.department, input.title, input.summary]);
      if (!row) throw new WorkflowError("Choose an open call and a department you teach in.");
      await audit(client, scope, row.id, "grant.drafted", 1);
      return row.id;
    }
    const where = writable[scope.role];
    if (!where) throw unavailable();
    const { rows: [a] } = await client.query<{ state: string; revision: number; total: number; lines: number; max: number; open: boolean }>(`SELECT a.state,a.revision,
        coalesce((SELECT sum(l.amount_paise) FROM grant_budget_line l WHERE (l.institution_id,l.application_id)=(a.institution_id,a.id)),0)::float8 AS total,
        (SELECT count(*)::int FROM grant_budget_line l WHERE (l.institution_id,l.application_id)=(a.institution_id,a.id)) AS lines,
        g.max_paise::float8 AS max,g.withdrawn_at IS NULL AND g.closes_on >= ${today} AS open
      FROM grant_application a JOIN grant_call g ON (g.institution_id,g.id)=(a.institution_id,a.call_id) JOIN institution i ON i.id=a.institution_id
      WHERE a.institution_id=$1 AND a.id=$3 AND ${where} FOR UPDATE OF a`, [scope.institution, scope.account, input.application]);
    if (!a) throw unavailable();
    if (a.revision !== input.expected) throw stale();
    const revision = a.revision + 1;
    const key = [scope.institution, input.application];
    const editing = input.operation === "edit" || input.operation === "add-line" || input.operation === "remove-line";
    if (editing) {
      if (scope.role !== "faculty" || a.state !== "draft") throw new WorkflowError("Only a draft can be changed. A returned application comes back as a draft.");
      if (input.operation === "edit") await client.query("UPDATE grant_application SET title=$3,summary=$4 WHERE institution_id=$1 AND id=$2", [...key, input.title, input.summary]);
      else if (input.operation === "add-line") {
        if (a.lines >= 50) throw new WorkflowError("A budget can have up to 50 lines.");
        await client.query(`INSERT INTO grant_budget_line (institution_id,application_id,line,category,description,amount_paise)
          SELECT $1,$2,coalesce(max(line),0)+1,$3,$4,$5 FROM grant_budget_line WHERE institution_id=$1 AND application_id=$2`,
        [...key, input.category, input.description, input.amount]);
      } else {
        const { rowCount } = await client.query("DELETE FROM grant_budget_line WHERE institution_id=$1 AND application_id=$2 AND line=$3", [...key, input.line]);
        if (!rowCount) throw stale();
      }
      await client.query("UPDATE grant_application SET revision=$3 WHERE institution_id=$1 AND id=$2", [...key, revision]);
      await audit(client, scope, input.application, `grant.${input.operation === "edit" ? "edited" : input.operation === "add-line" ? "line_added" : "line_removed"}`, revision);
      return input.application;
    }
    const move = moves[`${input.operation}:${scope.role}`];
    if (!move) throw unavailable();
    if (!move.from.includes(a.state)) throw new WorkflowError("This application is not at that step any more. Refresh to see where it is.");
    if (input.operation === "submit") {
      if (!a.open) throw new WorkflowError("This call has closed or was withdrawn.");
      if (!a.lines) throw new WorkflowError("Add at least one budget line before sending.");
      if (a.total > a.max) throw new WorkflowError(`The budget total ${rupees(a.total)} is above this call's limit of ${rupees(a.max)}.`);
    }
    let awarded: number | null = null;
    if (input.operation === "award") {
      if (input.amount > a.total) throw new WorkflowError(`The awarded amount cannot be more than the ${rupees(a.total)} requested.`);
      awarded = input.amount;
    }
    await client.query("UPDATE grant_application SET state=$3,revision=$4,awarded_paise=$5 WHERE institution_id=$1 AND id=$2", [...key, move.to, revision, awarded]);
    await client.query(`INSERT INTO grant_step (institution_id,application_id,seq,action,actor_id,note)
      SELECT $1,$2,coalesce(max(seq),0)+1,$3,$4,$5 FROM grant_step WHERE institution_id=$1 AND application_id=$2`,
    [...key, move.step, scope.account, "note" in input ? input.note ?? null : null]);
    await audit(client, scope, input.application, `grant.${move.step}`, revision);
    return input.application;
  });
}
