import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// Anti-ragging (batch P, db/990). Reports go to a committee the office or principal names from current staff. A reporter
// may stay anonymous: who filed a report is kept in ragging_reporter, which the app role cannot read. Only a current
// principal can reveal an anonymous reporter, through a database function that records the reason and an audit event.
// An anonymous report writes no audit event naming the reporter, and the committee sees only the date it was made.
const unavailable = () => new WorkflowError("This is unavailable or has already changed.");
const STAFF = ["faculty", "hod", "admin", "principal"] as const;
const isStaff = (role: Scope["role"]) => (STAFF as readonly string[]).includes(role);
const managers = (role: Scope["role"]) => role === "admin" || role === "principal";

// $1 institution, $2 account, $3 role: a current committee member acting in a current staff role.
const onCommittee = `($3 IN ('faculty','hod','admin','principal') AND EXISTS (SELECT 1 FROM ragging_committee_member c
  JOIN membership m ON m.institution_id=c.institution_id AND m.account_id=c.account_id AND m.role=$3 AND m.ended_at IS NULL
  WHERE c.institution_id=$1 AND c.account_id=$2 AND c.ended_at IS NULL))`;
const principal = `($3='principal' AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='principal' AND m.ended_at IS NULL))`;

async function lockMember(client: PoolClient, scope: Scope) {
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, scope.role]);
  if (!rowCount) throw unavailable();
}

/** The current committee, shown to every member of the college so they know who handles reports. */
export async function committee(scope: Scope) {
  return (await db.query<{ id: string; account_id: string; name: string }>(`SELECT c.id,c.account_id,u.name FROM ragging_committee_member c JOIN "user" u ON u.id=c.account_id
    WHERE c.institution_id=$1 AND c.ended_at IS NULL
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=c.account_id AND m.role IN ('faculty','hod','admin','principal') AND m.ended_at IS NULL)
    ORDER BY u.name`, [scope.institution, scope.account, scope.role])).rows;
}

/** Office or principal: current staff who are not yet on the committee. */
export async function committeeCandidates(scope: Scope) {
  if (!managers(scope.role)) return [];
  return (await db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
    WHERE m.institution_id=$1 AND m.role IN ('faculty','hod','admin','principal') AND m.ended_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM ragging_committee_member c WHERE c.institution_id=$1 AND c.account_id=m.account_id AND c.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
    ORDER BY u.name,u.id`, [scope.institution, scope.account, scope.role])).rows;
}

const committeeInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("add"), account: z.string().min(1).max(100) }),
  z.object({ operation: z.literal("remove"), member: z.uuid() }),
]);
/** Office or principal adds a current staff member to the committee, or removes one. */
export async function changeCommittee(scope: Scope, raw: unknown) {
  const input = committeeInput.parse(raw);
  if (!managers(scope.role)) throw unavailable();
  return transaction(async client => {
    await lockMember(client, scope);
    if (input.operation === "add") {
      const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role IN ('faculty','hod','admin','principal')
        AND ended_at IS NULL FOR SHARE`, [scope.institution, input.account]);
      if (!rowCount) throw new WorkflowError("Choose a current staff member.");
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO ragging_committee_member (institution_id,account_id,added_by) VALUES ($1,$2,$3)
        ON CONFLICT DO NOTHING RETURNING id`, [scope.institution, input.account, scope.account]);
      if (!row) throw new WorkflowError("This person is already on the committee.");
      await audit(client, scope, row.id, "ragging.committee_added");
      return;
    }
    const { rowCount } = await client.query(`UPDATE ragging_committee_member SET ended_at=clock_timestamp(),ended_by=$3
      WHERE institution_id=$1 AND id=$2 AND ended_at IS NULL`, [scope.institution, input.member, scope.account]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, input.member, "ragging.committee_removed");
  });
}

export type RaggingReport = { id: string; anonymous: boolean; reporter: string | null; what_happened: string; where_when: string | null;
  state: "open" | "in_review" | "closed"; outcome: string | null; created_at: Date; closed_at: Date | null; revealed: boolean;
  notes: { author: string; body: string; created_at: string }[] };

/** Committee members and the principal: every report. The reporter is named only on named reports (and, for the principal, revealed ones). */
export async function raggingReports(scope: Scope): Promise<RaggingReport[]> {
  if (!isStaff(scope.role)) return [];
  const { rows } = await db.query<RaggingReport & { named_reporter_id: string | null }>(`SELECT k.id,k.anonymous,k.named_reporter_id,
      ${studentName("k.institution_id", "k.named_reporter_id", "nu.name")} AS reporter,k.what_happened,k.where_when,k.state,k.outcome,k.created_at,k.closed_at,
      EXISTS (SELECT 1 FROM ragging_reveal v WHERE (v.institution_id,v.report_id)=(k.institution_id,k.id)) AS revealed,
      coalesce((SELECT json_agg(json_build_object('author',au.name,'body',n.body,'created_at',n.created_at) ORDER BY n.created_at)
        FROM ragging_note n JOIN "user" au ON au.id=n.author_id WHERE (n.institution_id,n.report_id)=(k.institution_id,k.id)),'[]') AS notes
    FROM ragging_report k LEFT JOIN "user" nu ON nu.id=k.named_reporter_id
    WHERE k.institution_id=$1 AND (${onCommittee} OR ${principal})
    ORDER BY (k.state<>'closed') DESC,k.created_at DESC LIMIT 200`, [scope.institution, scope.account, scope.role]);
  if (scope.role !== "principal" || !rows.some(r => r.revealed)) return rows.map(({ named_reporter_id: _, ...r }) => r);
  const revealed = new Map((await db.query<{ report_id: string; name: string }>(`SELECT x.report_id,${studentName("$1", "x.reporter_id", "u.name")} AS name
    FROM ragging_revealed_reporters($1,$2) x JOIN "user" u ON u.id=x.reporter_id`, [scope.institution, scope.account])).rows.map(r => [r.report_id, r.name]));
  return rows.map(({ named_reporter_id: _, ...r }) => ({ ...r, reporter: r.reporter ?? revealed.get(r.id) ?? null }));
}

/** Whether the viewer is on the committee (and so can act on reports). */
export async function onRaggingCommittee(scope: Scope) {
  return (await db.query(`SELECT 1 WHERE ${onCommittee}`, [scope.institution, scope.account, scope.role])).rowCount === 1;
}

/** A reporter's own reports, named or anonymous: state and outcome only. */
export async function ownRaggingReports(scope: Scope) {
  return (await db.query<{ id: string; anonymous: boolean; state: RaggingReport["state"]; outcome: string | null; created_at: Date }>(
    `SELECT k.id,k.anonymous,k.state,k.outcome,k.created_at FROM ragging_report k
     WHERE k.institution_id=$1 AND k.id IN (SELECT ragging_own_reports($1,$2))
       AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
     ORDER BY k.created_at DESC LIMIT 50`, [scope.institution, scope.account, scope.role])).rows;
}

const reportInput = z.object({
  what_happened: z.string().trim().min(1, "Tell us what happened, in your own words.").max(4000),
  where_when: z.string().trim().max(300).optional().transform(v => v || null),
  anonymous: z.boolean(),
});
/** Any current member reports ragging, by name or anonymously. */
export async function reportRagging(scope: Scope, raw: unknown) {
  const input = reportInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO ragging_report (institution_id,anonymous,named_reporter_id,what_happened,where_when)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`, [scope.institution, input.anonymous, input.anonymous ? null : scope.account, input.what_happened, input.where_when]);
    await client.query("INSERT INTO ragging_reporter (institution_id,report_id,reporter_id) VALUES ($1,$2,$3)", [scope.institution, row.id, scope.account]);
    // An audit event names its actor, and the office can search audit events, so an anonymous report writes none: the sealed
    // ragging_reporter row is its record of who filed it.
    if (!input.anonymous) await audit(client, scope, row.id, "ragging.reported");
    return row.id;
  });
}

async function lockOpenReport(client: PoolClient, scope: Scope, report: string) {
  if (!isStaff(scope.role)) throw unavailable();
  await lockMember(client, scope);
  const { rowCount } = await client.query(`SELECT 1 FROM ragging_report k WHERE k.institution_id=$1 AND k.id=$4 AND k.state<>'closed' AND ${onCommittee} FOR UPDATE OF k`,
    [scope.institution, scope.account, scope.role, report]);
  if (!rowCount) throw unavailable();
}

const noteInput = z.object({ report: z.uuid(), body: z.string().trim().min(1, "Write the note.").max(2000) });
/** A committee member adds a note; an open report moves to in review. */
export async function addRaggingNote(scope: Scope, raw: unknown) {
  const input = noteInput.parse(raw);
  return transaction(async client => {
    await lockOpenReport(client, scope, input.report);
    await client.query("INSERT INTO ragging_note (institution_id,report_id,author_id,body) VALUES ($1,$2,$3,$4)", [scope.institution, input.report, scope.account, input.body]);
    await client.query("UPDATE ragging_report SET state='in_review' WHERE institution_id=$1 AND id=$2 AND state='open'", [scope.institution, input.report]);
    await audit(client, scope, input.report, "ragging.noted");
  });
}

const closeInput = z.object({ report: z.uuid(), outcome: z.string().trim().min(1, "Write the outcome the reporter will see.").max(1000) });
/** A committee member closes a report with the outcome the reporter will see. */
export async function closeRaggingReport(scope: Scope, raw: unknown) {
  const input = closeInput.parse(raw);
  return transaction(async client => {
    await lockOpenReport(client, scope, input.report);
    await client.query("UPDATE ragging_report SET state='closed',outcome=$3,closed_by=$4,closed_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.report, input.outcome, scope.account]);
    await audit(client, scope, input.report, "ragging.closed");
  });
}

const revealInput = z.object({ report: z.uuid(), reason: z.string().trim().min(10, "Give the reason in at least 10 characters.").max(1000) });
/** The principal reveals who filed an anonymous report, with a reason. The database function records the reveal and its audit event. */
export async function revealRaggingReporter(scope: Scope, raw: unknown) {
  const input = revealInput.parse(raw);
  if (scope.role !== "principal") throw unavailable();
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ reporter: string | null }>("SELECT ragging_reveal_reporter($1,$2,$3,$4) AS reporter",
      [scope.institution, input.report, scope.account, input.reason]);
    if (!row.reporter) throw unavailable();
    return row.reporter;
  });
}

export type Undertaking = { student_id: string; name: string; usn: string | null; submitted_on: string | null };
/** Office and principal: every current student's undertaking status. Student: their own. */
export async function undertakings(scope: Scope): Promise<Undertaking[]> {
  if (scope.role !== "student" && !managers(scope.role)) return [];
  return (await db.query<Undertaking>(`SELECT m.account_id AS student_id,${studentName("$1", "m.account_id")} AS name,p.usn,
      to_char(t.submitted_on,'YYYY-MM-DD') AS submitted_on
    FROM membership m JOIN "user" u ON u.id=m.account_id
    LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(m.institution_id,m.account_id)
    LEFT JOIN ragging_undertaking t ON (t.institution_id,t.student_id)=(m.institution_id,m.account_id)
    WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL AND ($3<>'student' OR m.account_id=$2)
      AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
    ORDER BY name,m.account_id LIMIT 2000`, [scope.institution, scope.account, scope.role])).rows;
}

const undertakingInput = z.object({ student: z.string().min(1).max(100), submitted: z.enum(["yes", "no"]), submitted_on: z.iso.date().optional() })
  .refine(v => v.submitted === "no" || v.submitted_on, { message: "Give the date the undertaking was submitted.", path: ["submitted_on"] });
/** The office records whether a current student has submitted the undertaking, and on which date. */
export async function recordUndertaking(scope: Scope, raw: unknown) {
  const input = undertakingInput.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  const on = input.submitted === "yes" ? input.submitted_on! : null;
  return transaction(async client => {
    await lockMember(client, scope);
    const { rows: [student] } = await client.query<{ id: string; ok: boolean }>(`SELECT m.id,($3::date IS NULL OR $3::date <= (clock_timestamp() AT TIME ZONE i.timezone)::date) AS ok
      FROM membership m JOIN institution i ON i.id=m.institution_id
      WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL FOR SHARE OF m`, [scope.institution, input.student, on]);
    if (!student) throw unavailable();
    if (!student.ok) throw new WorkflowError("The date cannot be in the future.");
    await client.query(`INSERT INTO ragging_undertaking (institution_id,student_id,submitted_on,recorded_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id,student_id) DO UPDATE SET submitted_on=EXCLUDED.submitted_on,recorded_by=EXCLUDED.recorded_by,recorded_at=clock_timestamp()`,
    [scope.institution, input.student, on, scope.account]);
    await audit(client, scope, student.id, "ragging.undertaking_recorded");
  });
}
