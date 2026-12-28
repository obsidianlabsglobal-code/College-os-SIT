import { cache } from "react";
import { optionalPhone } from "./phone";
import { usnField } from "./usn";
import { z } from "zod";
import { db, transaction } from "./db";
import { audit, WorkflowError } from "./assignments";
import { onlyFor, stale } from "./workflow-error";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { notSuspendedSql } from "./suspension-sql";
import { lockSectionRoster, newestTerm } from "./class-subjects";

const previewEmail = z.string().trim().toLowerCase().max(254).regex(/^[a-z0-9][a-z0-9._+-]{0,63}@nexus\.example\.invalid$/);
const approval = z.object({ email: previewEmail, section: z.uuid(), term: z.uuid() }).strict();
const id = z.uuid();
const unavailable = () => new WorkflowError("Student admission is unavailable.");

export async function studentAdmissions(current: Scope) {
  if (current.role !== "admin") throw unavailable();
  const { rows } = await db.query<{
    id: string; email: string; section: string; term: string; revoked_at: Date | null;
  }>(
    `SELECT a.id,a.email,s.name AS section,t.name AS term,a.revoked_at
     FROM student_admission a
     JOIN section s ON (s.institution_id,s.id)=(a.institution_id,a.section_id)
     JOIN academic_term t ON (t.institution_id,t.id)=(a.institution_id,a.term_id)
     WHERE a.institution_id=$1 AND EXISTS (
       SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2
       AND m.role='admin' AND m.ended_at IS NULL
     )
     ORDER BY (a.revoked_at IS NOT NULL), a.approved_at DESC, a.id LIMIT 500`,
    [current.institution,current.account],
  );
  return rows;
}

async function requireAdmin(client: Pick<import("pg").PoolClient, "query">, current: Scope) {
  const authority = await client.query(
    `SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2
     AND role='admin' AND ended_at IS NULL FOR SHARE`, [current.institution,current.account],
  );
  if (!authority.rowCount) throw unavailable();
}

export async function approvePreviewStudent(current: Scope, input: unknown) {
  if (current.role !== "admin") throw unavailable();
  const parsed = approval.safeParse(input);
  if (!parsed.success) throw new WorkflowError("Use an example email ending in @nexus.example.invalid and select a section and term.");
  const { email, section, term } = parsed.data;
  return transaction(async client => {
    await requireAdmin(client,current);
    const result = await client.query<{ id: string }>(
      `INSERT INTO student_admission (institution_id,email,section_id,term_id,approved_by)
       SELECT $1,$2,$3,$4,$5
       WHERE EXISTS (SELECT 1 FROM section WHERE institution_id=$1 AND id=$3)
         AND EXISTS (SELECT 1 FROM academic_term WHERE institution_id=$1 AND id=$4)
       ON CONFLICT (institution_id,email) WHERE revoked_at IS NULL DO NOTHING RETURNING id`,
      [current.institution,email,section,term,current.account],
    );
    const entry = result.rows[0];
    if (!entry) throw new WorkflowError("An active approval already exists or the selected section or term is unavailable.");
    await audit(client,current,entry.id,"onboarding.student_approved");
    return entry.id;
  });
}

const endStudentRosters = (client: import("pg").PoolClient, institution: string, account: string) => client.query(
  "UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL", [institution, account]);

export async function revokePreviewStudent(current: Scope, input: unknown) {
  if (current.role !== "admin") throw unavailable();
  const parsed = id.safeParse(input);
  if (!parsed.success) throw unavailable();
  return transaction(async client => {
    await requireAdmin(client,current);
    const result = await client.query<{ id: string; email: string; section_id: string; term_id: string }>(
      `UPDATE student_admission SET revoked_at=clock_timestamp()
       WHERE institution_id=$1 AND id=$2 AND revoked_at IS NULL RETURNING id,email,section_id,term_id`, [current.institution,parsed.data],
    );
    const entry = result.rows[0];
    if (!entry) throw new WorkflowError("No active approval found.");
    // An approval that admitted the student (a join request or the office's list) gave them their student post here, so revoking it ends
    // that post and every class with it. A recorded approval that admitted nobody ends the rosters of its own section and term, and the
    // post only if nothing else remains.
    const { rows: [person] } = await client.query<{ id: string }>('SELECT id FROM "user" WHERE lower(email)=$1', [entry.email]);
    if (person) {
      const { rowCount: admitted } = await client.query(`SELECT 1 FROM signup_request WHERE institution_id=$1 AND admission_id=$2 AND account_id=$3
        UNION ALL SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND subject_id=$3 AND action='roster_import.student_admitted'`, [current.institution, entry.id, person.id]);
      if (admitted) await endStudentRosters(client, current.institution, person.id);
      await client.query(`UPDATE roster r SET ended_at=clock_timestamp() FROM offering o WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student'
        AND r.ended_at IS NULL AND (o.institution_id,o.id)=(r.institution_id,r.offering_id) AND o.section_id=$3 AND (o.term_id=$4
          OR o.term_id IN (SELECT mv.to_term_id FROM semester_move mv JOIN semester_move_student ms ON (ms.institution_id,ms.move_id)=(mv.institution_id,mv.id)
            WHERE mv.institution_id=$1 AND mv.section_id=$3 AND ms.student_id=$2 AND ms.outcome='moved' AND mv.undone_at IS NULL))`,
      [current.institution, person.id, entry.section_id, entry.term_id]);
      await client.query(`UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM roster WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL)`, [current.institution, person.id]);
    }
    await audit(client,current,entry.id,"onboarding.student_revoked",undefined,person?.id);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Pilot sign-up (cc/pilot-access). A person signs in with an email code, then asks to join a section in a switched-on
// department. A current teacher or the class mentor of that section approves (one or many) or rejects with a reason.
// Approval records a student_admission (the office keeps revoke) and creates the membership and section rosters.
// ---------------------------------------------------------------------------------------------------------------------
type Applicant = { id: string; email: string; emailVerified: boolean; name: string };

/** Sections open for sign-up in an institution: those with an offering in a course of a switched-on department. */
export async function joinOptions(institution: string) {
  const id = z.uuid().safeParse(institution);
  if (!id.success) return [];
  return (await db.query<{ section_id: string; term_id: string; label: string }>(`SELECT DISTINCT ON (s.id) s.id AS section_id,o.term_id,
      s.name||' · '||d.name||' · '||t.name AS label
    FROM section s JOIN offering o ON (o.institution_id,o.section_id)=(s.institution_id,s.id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    WHERE s.institution_id=$1 AND o.retired_at IS NULL AND c.retired_at IS NULL ORDER BY s.id,t.created_at DESC,t.id DESC`, [id.data])).rows.sort((a, b) => a.label.localeCompare(b.label));
}

export async function institutionName(institution: string) {
  const id = z.uuid().safeParse(institution);
  return id.success ? (await db.query<{ name: string }>("SELECT name FROM institution WHERE id=$1", [id.data])).rows[0]?.name ?? null : null;
}

const joinInput = z.object({ institution: z.uuid(), name: z.string().trim().min(2).max(120), usn: usnField,
  semester: z.coerce.number().int().min(1).max(10), section: z.uuid(), phone: optionalPhone });

export type JoinRequest = { id: string; institution: string; section: string; state: string; reason: string | null; created_at: Date };
export async function myJoinRequests(user: { id: string }) {
  return (await db.query<JoinRequest>(`SELECT r.id,i.name AS institution,s.name AS section,r.state,r.reason,r.created_at FROM signup_request r
    JOIN institution i ON i.id=r.institution_id JOIN section s ON (s.institution_id,s.id)=(r.institution_id,r.section_id)
    WHERE r.account_id=$1 ORDER BY r.created_at DESC LIMIT 10`, [user.id])).rows;
}

const suspended = async (client: import("pg").PoolClient, institution: string, account: string) =>
  !(await client.query(`SELECT 1 WHERE ${notSuspendedSql("$1", "$2")}`, [institution, account])).rowCount;

/** The signed-in applicant asks to join; they see nothing of the institution until approved. */
export function requestToJoin(user: Applicant, raw: unknown) {
  const input = joinInput.parse(raw);
  if (!user.emailVerified) throw new WorkflowError("Confirm your email first by signing in with an emailed code.");
  return transaction(async client => {
    const option = (await joinOptions(input.institution)).find(o => o.section_id === input.section);
    if (!option) throw new WorkflowError("Choose a section that is open for sign-up.");
    if (await suspended(client, input.institution, user.id)) throw new WorkflowError("Your access to this college is suspended. Ask the college office.");
    const { rowCount: member } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL",
      [input.institution, user.id]);
    if (member) throw new WorkflowError("You are already a student here.");
    // An earlier approval whose access has since ended (the office revoked it, or the student left) is closed, so it cannot block asking
    // again, for example for the right class. Who approved it and when stay on the row and in the audit log.
    await client.query(`UPDATE signup_request SET state='rejected',reason='Your access from this request has ended. You asked to join again.'
      WHERE institution_id=$1 AND account_id=$2 AND state='approved'`, [input.institution, user.id]);
    const { rowCount: usnTaken } = await client.query("SELECT 1 FROM person_detail WHERE institution_id=$1 AND usn=$2 AND account_id<>$3", [input.institution, input.usn, user.id]);
    if (usnTaken) throw new WorkflowError("This USN is already registered. Ask your class mentor if this is wrong.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id,phone)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [input.institution, user.id, input.name, input.usn, input.semester, input.section, option.term_id,
        input.phone ?? null]);
      await audit(client, { institution: input.institution, account: user.id, role: "student" }, row.id, "signup.requested");
      return row.id;
    } catch (error) {
      if ((error as { constraint?: string }).constraint === "signup_request_open_usn") throw new WorkflowError("This USN already has a request. Ask your class mentor if this is wrong.");
      if ((error as { constraint?: string }).constraint === "signup_request_open_account") throw new WorkflowError("You already have a request waiting for a decision.");
      throw error;
    }
  });
}

/**
 * Who may decide a student's request, by the approver's active role ($3 below is that role):
 * - faculty: a current teacher of any offering of the section, or its current class mentor who is a current teacher;
 * - hod: the current head of a department that has a course offered in the section;
 * - admin: a current office member of the college (the office can admit and revoke students anyway).
 */
const approvesAs = (section: string, role: string) => `CASE ${role}
  WHEN 'faculty' THEN ${approves(section)}
  WHEN 'hod' THEN EXISTS (SELECT 1 FROM membership hm JOIN course hc ON (hc.institution_id,hc.department_id)=(hm.institution_id,hm.department_id)
      JOIN offering ho ON (ho.institution_id,ho.course_id)=(hc.institution_id,hc.id)
    WHERE hm.institution_id=$1 AND hm.account_id=$2 AND hm.role='hod' AND hm.ended_at IS NULL AND ho.section_id=${section})
  WHEN 'admin' THEN EXISTS (SELECT 1 FROM membership om WHERE om.institution_id=$1 AND om.account_id=$2 AND om.role='admin' AND om.ended_at IS NULL)
  ELSE false END`;
export const studentApproverRoles = ["faculty", "hod", "admin"];

/** A current teacher of any offering of the section, or its current class mentor who is a current teacher. */
const approves = (section: string) => `EXISTS (SELECT 1 FROM membership am WHERE am.institution_id=$1 AND am.account_id=$2 AND am.role='faculty' AND am.ended_at IS NULL)
  AND (EXISTS (SELECT 1 FROM roster ar JOIN offering ao ON (ao.institution_id,ao.id)=(ar.institution_id,ar.offering_id)
      WHERE ar.institution_id=$1 AND ar.account_id=$2 AND ar.role='faculty' AND ar.ended_at IS NULL AND ao.section_id=${section})
    OR EXISTS (SELECT 1 FROM section_mentor sm WHERE sm.institution_id=$1 AND sm.section_id=${section} AND sm.account_id=$2 AND sm.ended_at IS NULL))`;

export type PendingStudent = { id: string; name: string; typed_name: string; email: string; usn: string; semester: number; section: string; phone: string | null;
  state: string; reason: string | null; created_at: Date;
  /** Waiting requests only: the day this person's earlier student post here ended, and whether the office ended it that day by hand. */
  left_on: Date | null; removed: boolean; /** The reader approved this person moments ago and may still undo it. */ undo: boolean };
export const DECIDED_SHOWN = 100;
/** Requests in the approver's own sections: every one still waiting, however many, then the newest decisions of the last 30 days. */
export async function sectionRequests(scope: Scope) {
  if (!studentApproverRoles.includes(scope.role)) return [];
  return (await db.query<PendingStudent>(`SELECT r.id,${studentName("$1", "r.account_id", "r.name")} AS name,r.name AS typed_name,u.email,r.usn,r.semester,s.name AS section,r.phone,r.state,r.reason,r.created_at,
      earlier.ended_at AS left_on,coalesce(earlier.removed,false) AS removed,(${canUndo}) AS undo
    FROM signup_request r JOIN "user" u ON u.id=r.account_id JOIN section s ON (s.institution_id,s.id)=(r.institution_id,r.section_id)
    LEFT JOIN LATERAL (SELECT m.ended_at,EXISTS (SELECT 1 FROM audit_event e WHERE e.institution_id=m.institution_id
          AND e.occurred_at BETWEEN m.ended_at-interval '1 minute' AND m.ended_at+interval '1 minute'
          AND (e.subject_id=m.account_id AND e.action IN ('onboarding.student_revoked','account.offboarded') OR e.entity_id=m.id AND e.action='institution.end')) AS removed
        FROM membership m WHERE m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NOT NULL) earlier ON r.state='pending'
    WHERE r.institution_id=$1 AND ${approvesAs("r.section_id", "$3::text")} AND (r.state='pending' OR r.id IN (SELECT x.id FROM signup_request x
      WHERE x.institution_id=$1 AND x.state<>'pending' AND x.decided_at > clock_timestamp()-interval '30 days' AND ${approvesAs("x.section_id", "$3::text")}
      ORDER BY x.decided_at DESC,x.id LIMIT ${DECIDED_SHOWN}))
    ORDER BY (r.state='pending') DESC,CASE WHEN r.state<>'pending' THEN r.decided_at END DESC,s.name,name`, [scope.institution, scope.account, scope.role])).rows;
}

/** How many students wait for this approver's decision: the same rule as sectionRequests, for Today and the menu badge. */
export const pendingStudentCount = cache(async function pendingStudentCount(scope: Scope) {
  if (!studentApproverRoles.includes(scope.role)) return 0;
  return (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM signup_request r
    WHERE r.institution_id=$1 AND r.state='pending' AND ${approvesAs("r.section_id", "$3::text")}`, [scope.institution, scope.account, scope.role])).rows[0].n;
});

const decision = z.object({ requests: z.array(z.uuid()).min(1).max(300), decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(300).optional() });
/** Approve or reject one or many requests the approver may decide; all succeed or none do. */
export function decideJoinRequests(scope: Scope, raw: unknown) {
  const input = decision.parse(raw);
  if (input.decision === "rejected" && !input.reason) throw new WorkflowError("Give a reason the student will see.", { reason: "Give a reason the student will see." });
  if (!studentApproverRoles.includes(scope.role)) throw onlyFor("faculty", "hod", "admin");
  return transaction(async client => {
    const { rowCount: active } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!active) throw stale();
    let done = 0, already = 0;
    // Every class list this answer touches is locked first, class by class in one order, so two people approving students of the same
    // classes wait for each other instead of blocking each other.
    if (input.decision === "approved") for (const { section_id } of (await client.query<{ section_id: string }>(`SELECT DISTINCT section_id FROM signup_request
      WHERE institution_id=$1 AND id=ANY($2::uuid[]) ORDER BY section_id`, [scope.institution, input.requests])).rows) await lockSectionRoster(client, scope.institution, section_id);
    // A student approved after their class moved to the next semester joins that semester, whatever the term was when they asked. The
    // class list is locked before the term is read, so a move that is being made right now is waited for (lib/semester-move.ts).
    for (const requestId of [...new Set(input.requests)].sort()) {
      const { rows: [r] } = await client.query<{ state: string; decided_by: string | null; account_id: string; section_id: string; term_id: string; usn: string; semester: number;
        phone: string | null; email: string; allowed: boolean; open: boolean; name: string }>(`SELECT r.state,r.decided_by,r.account_id,r.section_id,t.term_id,r.usn,r.phone,r.name,
          coalesce((SELECT mv.to_semester FROM semester_move mv WHERE mv.institution_id=$1 AND mv.section_id=r.section_id AND mv.from_term_id=r.term_id AND mv.to_term_id=t.term_id
            AND mv.from_semester=r.semester AND mv.undone_at IS NULL),r.semester) AS semester,
          lower(u.email) AS email,${approvesAs("r.section_id", "$4::text")} AS allowed,
          EXISTS (SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
            JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
            WHERE o.institution_id=$1 AND o.section_id=r.section_id AND o.term_id=t.term_id) AS open
        FROM signup_request r JOIN "user" u ON u.id=r.account_id
        CROSS JOIN LATERAL (SELECT ${newestTerm("$1", "r.section_id")} AS term_id) t WHERE r.institution_id=$1 AND r.id=$3 FOR UPDATE OF r`, [scope.institution, scope.account, requestId, scope.role]);
      if (!r || !r.allowed) throw new WorkflowError(scope.role === "faculty" ? "You can decide requests only for sections you teach or mentor."
        : "You can decide requests only for sections of your department.");
      // Approved already, by a second press or by somebody else a moment ago: what this person asked for is true, so nothing is written twice.
      if (r.state === input.decision && (r.state === "approved" || r.decided_by === scope.account)) { already++; continue; }
      if (r.state !== "pending") throw new WorkflowError(`${r.name} was already ${r.state} by somebody else, so nothing here was changed. Refresh and try again.`);
      if (input.decision === "rejected") {
        await client.query("UPDATE signup_request SET state='rejected',reason=$3,decided_by=$4,decided_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
          [scope.institution, requestId, input.reason, scope.account]);
        await audit(client, scope, requestId, "signup.rejected", undefined, r.account_id);
        done++;
        continue;
      }
      if (!r.open) throw new WorkflowError("This section's department is not switched on.");
      const { rowCount: usnTaken } = await client.query("SELECT 1 FROM person_detail WHERE institution_id=$1 AND usn=$2 AND account_id<>$3", [scope.institution, r.usn, r.account_id]);
      if (usnTaken) throw new WorkflowError(`USN ${r.usn} already belongs to another student.`);
      // Kept for undoApproval: what the student's record said before, if they had one from an earlier time here.
      await client.query(`UPDATE signup_request SET details_before=coalesce((SELECT jsonb_build_object('usn',p.usn,'semester',p.semester,'phone',p.phone) FROM person_detail p
        WHERE p.institution_id=$1 AND p.account_id=$3),'{}') WHERE institution_id=$1 AND id=$2`, [scope.institution, requestId, r.account_id]);
      const admission = await admitStudent(client, { institution: scope.institution, account: r.account_id, email: r.email, section: r.section_id, term: r.term_id,
        approvedBy: scope.account, usn: r.usn, semester: r.semester, phone: r.phone });
      // A student who signed in by email code has no account name yet: use the name they typed when asking to join.
      await client.query(`UPDATE "user" SET name=$2,"updatedAt"=now() WHERE id=$1 AND (name IS NULL OR btrim(name)='' OR lower(name)=lower(email))`, [r.account_id, r.name]);
      await client.query("UPDATE signup_request SET state='approved',decided_by=$3,decided_at=clock_timestamp(),admission_id=$4 WHERE institution_id=$1 AND id=$2",
        [scope.institution, requestId, scope.account, admission.id]);
      await audit(client, scope, requestId, "signup.approved", undefined, r.account_id);
      done++;
    }
    return { done, already };
  });
}

export const UNDO_MINUTES = 10;
// $1 institution, $2 the approver, $3 their role. Their own approval of request `r`, made in the last minutes, of a student who has not
// used the class yet: no attendance, work handed in or marks since.
const canUndo = `r.state='approved' AND r.decided_by=$2 AND r.decided_at>clock_timestamp()-interval '${UNDO_MINUTES} minutes'
  AND ${approvesAs("r.section_id", "$3::text")}
  AND EXISTS (SELECT 1 FROM student_admission a WHERE a.institution_id=$1 AND a.id=r.admission_id AND a.revoked_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM class_attendance_mark cm JOIN class_attendance_revision cr ON (cr.institution_id,cr.session_id,cr.revision)=(cm.institution_id,cm.session_id,cm.revision)
    WHERE cm.institution_id=$1 AND cm.student_id=r.account_id AND cr.recorded_at>=r.decided_at)
  AND NOT EXISTS (SELECT 1 FROM submission sb WHERE sb.institution_id=$1 AND sb.student_id=r.account_id AND sb.submitted_at>=r.decided_at)
  AND NOT EXISTS (SELECT 1 FROM internal_mark im WHERE im.institution_id=$1 AND im.student_id=r.account_id AND im.recorded_at>=r.decided_at)`;

/** Undoes this approver's own approval of one student within a few minutes: the class access it gave ends and the request waits again.
 * Nobody can undo another person's decision here; the office's own way to end access stays as it was. */
export function undoApproval(scope: Scope, raw: unknown) {
  const { request } = z.object({ request: z.uuid() }).parse(raw);
  if (!studentApproverRoles.includes(scope.role)) throw onlyFor("faculty", "hod", "admin");
  return transaction(async client => {
    const { rowCount: active } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!active) throw stale();
    const { rows: [asked] } = await client.query<{ section_id: string; account_id: string }>("SELECT section_id,account_id FROM signup_request WHERE institution_id=$1 AND id=$2", [scope.institution, request]);
    if (!asked) throw stale();
    await lockSectionRoster(client, scope.institution, asked.section_id);
    // Marks, attendance and work handed in hold the student's places while they are saved. One that is being saved now is waited for here, so the
    // next question sees it; one that comes later finds the places ended.
    await client.query(`SELECT 1 FROM roster WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL ORDER BY offering_id FOR UPDATE`, [scope.institution, asked.account_id]);
    const { rows: [r] } = await client.query<{ account_id: string; admission_id: string; usn: string; name: string; undo: boolean; mine: boolean }>(
      `SELECT r.account_id,r.admission_id,r.usn,r.name,(${canUndo}) AS undo,(r.decided_by=$2 AND r.state='approved') AS mine FROM signup_request r WHERE r.institution_id=$1 AND r.id=$4 FOR UPDATE OF r`,
      [scope.institution, scope.account, scope.role, request]);
    if (!r || !r.mine) throw stale();
    if (!r.undo) throw new WorkflowError(`This can no longer be undone here, because more than ${UNDO_MINUTES} minutes have passed or the student has already used the class. Ask the college office to end their access.`);
    await client.query("UPDATE student_admission SET revoked_at=clock_timestamp() WHERE institution_id=$1 AND id=$2 AND revoked_at IS NULL", [scope.institution, r.admission_id]);
    await endStudentRosters(client, scope.institution, r.account_id);
    await client.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL", [scope.institution, r.account_id]);
    // The USN is free again for the student it belongs to, in case the wrong person had typed it. Somebody who studied here before gets back what
    // their record said, unless it was corrected since.
    await client.query(`UPDATE person_detail p SET usn=b.usn,semester=CASE WHEN b.was THEN b.semester ELSE p.semester END,phone=CASE WHEN b.was THEN b.phone ELSE p.phone END,updated_at=clock_timestamp()
      FROM (SELECT coalesce(details_before ? 'usn',false) AS was,details_before->>'usn' AS usn,(details_before->>'semester')::smallint AS semester,details_before->>'phone' AS phone
        FROM signup_request WHERE institution_id=$1 AND id=$4) b WHERE p.institution_id=$1 AND p.account_id=$2 AND p.usn=$3`, [scope.institution, r.account_id, r.usn, request]);
    await client.query("UPDATE signup_request SET state='pending',decided_by=NULL,decided_at=NULL,admission_id=NULL,details_before=NULL WHERE institution_id=$1 AND id=$2", [scope.institution, request]);
    await audit(client, scope, request, "signup.approval_undone", undefined, r.account_id);
    return r.name;
  });
}

/** True for two weeks after a teacher approved the member's sign-up here, so their first screens show the next step. */
export async function recentlyApproved(scope: Scope) {
  if (scope.role !== "student") return false;
  return !!(await db.query(`SELECT 1 FROM signup_request WHERE institution_id=$1 AND account_id=$2 AND state='approved'
    AND decided_at > clock_timestamp()-interval '14 days'`, [scope.institution, scope.account])).rowCount;
}

/** Grants a student access to a section and term: the admission record (the office can revoke it), the student membership,
 * rosters for the section's current subjects (switched-on, not retired), and their details. Shared by teacher approval and the office import. */
export async function admitStudent(client: import("pg").PoolClient, a: { institution: string; account: string; email: string; section: string; term: string;
  approvedBy: string; usn: string; semester: number; phone: string | null }) {
  if (await suspended(client, a.institution, a.account)) throw new WorkflowError(`${a.email} is suspended here. The office has to reinstate them first.`);
  // A student who left keeps an admission nobody revoked; it no longer gives access, so the new one replaces it.
  await client.query(`UPDATE student_admission SET revoked_at=clock_timestamp() WHERE institution_id=$1 AND email=$2 AND revoked_at IS NULL
    AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$3 AND role='student' AND ended_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$3 AND role='student' AND ended_at IS NULL)`, [a.institution, a.email, a.account]);
  const { rows: [admission] } = await client.query<{ id: string }>(`INSERT INTO student_admission (institution_id,email,section_id,term_id,approved_by)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (institution_id,email) WHERE revoked_at IS NULL DO NOTHING RETURNING id`,
  [a.institution, a.email, a.section, a.term, a.approvedBy]);
  if (!admission) throw new WorkflowError(`${a.email} already has an active admission.`);
  await lockSectionRoster(client, a.institution, a.section);
  // Somebody coming back starts with this class only: a post that was ended alone (College setup) left their old classes on the rolls.
  const { rowCount: current } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL", [a.institution, a.account]);
  if (!current) await endStudentRosters(client, a.institution, a.account);
  await client.query(`INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')
    ON CONFLICT (institution_id,account_id,role,department_id) DO UPDATE SET ended_at=NULL`, [a.institution, a.account]);
  await client.query(`INSERT INTO roster (institution_id,offering_id,account_id,role)
    SELECT o.institution_id,o.id,$3,'student' FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
    WHERE o.institution_id=$1 AND o.section_id=$2 AND o.term_id=$4 AND o.retired_at IS NULL AND c.retired_at IS NULL
    ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL`, [a.institution, a.section, a.account, a.term]);
  await client.query(`INSERT INTO person_detail (institution_id,account_id,phone,usn,semester) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (institution_id,account_id) DO UPDATE SET phone=EXCLUDED.phone,usn=EXCLUDED.usn,semester=EXCLUDED.semester,updated_at=clock_timestamp()`,
  [a.institution, a.account, a.phone, a.usn, a.semester]);
  return admission;
}
