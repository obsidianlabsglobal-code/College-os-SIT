import { cache } from "react";
import { z } from "zod";
import { optionalPhone } from "./phone";
import { db, transaction } from "./db";
import { audit, WorkflowError } from "./assignments";
import { onlyFor, stale } from "./workflow-error";
import type { Scope } from "./scope";
import { joinOptions } from "./student-admission";
import { newestTerm } from "./class-subjects";

// ---------------------------------------------------------------------------------------------------------------------
// Staff join links (one QR code per role). A person signs in with their own account (email code or Google), then asks to
// join the college as faculty, HOD, principal or office staff. Nothing is granted until a current office member (admin)
// approves; approval creates the role and, for faculty, the subjects the office picks and the class they mentor. Rejection needs a reason.
// ---------------------------------------------------------------------------------------------------------------------
export const staffJoinRoles = ["faculty", "hod", "principal", "admin"] as const;
export type StaffJoinRole = (typeof staffJoinRoles)[number];
export const staffRoleName: Record<StaffJoinRole, string> = { faculty: "Faculty", hod: "Head of department", principal: "Principal", admin: "Administration" };

export function staffJoinRole(value: unknown): StaffJoinRole | null {
  return staffJoinRoles.find(role => role === value) ?? null;
}

/** The college a join link opens when it names none: the only college on this deployment. */
export async function defaultInstitution(): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>("SELECT id FROM institution ORDER BY id LIMIT 2");
  return rows.length === 1 ? rows[0].id : null;
}

export async function activeDepartments(institution: string) {
  const id = z.uuid().safeParse(institution);
  if (!id.success) return [];
  return (await db.query<{ id: string; name: string }>("SELECT id,name FROM department WHERE institution_id=$1 AND active ORDER BY name", [id.data])).rows;
}

type Applicant = { id: string; email: string; emailVerified: boolean };
const optionalId = z.preprocess(v => v === "" || v === null ? undefined : v, z.uuid().optional());
const joinInput = z.object({
  institution: z.uuid(), role: z.enum(staffJoinRoles), name: z.string().trim().min(2).max(120),
  designation: z.preprocess(v => typeof v === "string" && v.trim() === "" ? undefined : v, z.string().trim().min(1).max(80).optional()),
  department: optionalId, sections: z.array(z.uuid()).max(12).default([]), mentor: optionalId,
  phone: optionalPhone,
});

export type StaffRequest = { id: string; role: StaffJoinRole; state: string; reason: string | null; created_at: Date };
export async function myStaffRequests(user: { id: string }, institution: string) {
  const id = z.uuid().safeParse(institution);
  if (!id.success) return [];
  return (await db.query<StaffRequest>(`SELECT id,role,state,reason,created_at FROM staff_join_request WHERE institution_id=$1 AND account_id=$2
    ORDER BY created_at DESC LIMIT 10`, [id.data, user.id])).rows;
}

/** Roles this account already holds at the college (current memberships). */
export async function heldRoles(user: { id: string }, institution: string) {
  const id = z.uuid().safeParse(institution);
  if (!id.success) return [];
  return (await db.query<{ role: string }>("SELECT DISTINCT role FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL",
    [id.data, user.id])).rows.map(r => r.role);
}

/** The signed-in person asks for a staff role; they get nothing until the office approves. */
export function requestStaffJoin(user: Applicant, raw: unknown) {
  const input = joinInput.parse(raw);
  if (!user.emailVerified) throw new WorkflowError("Confirm your email first by signing in with an emailed code or with Google.");
  if (input.role === "hod" && !input.department) throw new WorkflowError("Choose your department.");
  if (input.mentor && !input.sections.includes(input.mentor)) input.sections.push(input.mentor);
  return transaction(async client => {
    const { rowCount: college } = await client.query("SELECT 1 FROM institution WHERE id=$1", [input.institution]);
    if (!college) throw new WorkflowError("This join link is not valid. Ask the college office for the right one.");
    if (input.department) {
      const { rowCount } = await client.query("SELECT 1 FROM department WHERE institution_id=$1 AND id=$2 AND active", [input.institution, input.department]);
      if (!rowCount) throw new WorkflowError("Choose a department that is switched on.");
    }
    if (input.sections.length) {
      const open = new Set((await joinOptions(input.institution)).map(o => o.section_id));
      if (input.sections.some(s => !open.has(s))) throw new WorkflowError("Choose classes from the list.");
    }
    const { rowCount: held } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL
      AND ($3<>'hod' OR department_id=$4)`, [input.institution, user.id, input.role, input.department ?? null]);
    // A current teacher may ask again to add classes (the office approves the new classes the same way).
    if (held && !(input.role === "faculty" && input.sections.length))
      throw new WorkflowError(`You already have the ${staffRoleName[input.role]} role here. Open NEXUS and switch to it.`);
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO staff_join_request
        (institution_id,account_id,role,name,designation,department_id,sections,mentor_section_id,phone) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [input.institution, user.id, input.role, input.name, input.designation ?? null, input.department ?? null, [...new Set(input.sections)], input.mentor ?? null,
        input.phone ?? null]);
      // The applicant has no role here yet; the request is recorded under the role they asked for.
      await audit(client, { institution: input.institution, account: user.id, role: input.role }, row.id, "staff_join.requested");
      return row.id;
    } catch (error) {
      if ((error as { constraint?: string }).constraint === "staff_join_request_open") throw new WorkflowError("You already asked for this role. The college office will check it.");
      throw error;
    }
  });
}

export type PendingStaff = { id: string; name: string; email: string; role: StaffJoinRole; designation: string | null; department: string | null;
  sections: string[]; mentor: string | null; phone: string | null; state: string; reason: string | null; created_at: Date };

/** The office's list: waiting requests first, then the last 30 days of decisions. */
export async function staffRequests(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<PendingStaff>(`SELECT r.id,r.name,u.email,r.role,r.designation,d.name AS department,
      coalesce((SELECT array_agg(s.name ORDER BY s.name) FROM section s WHERE s.institution_id=r.institution_id AND s.id=ANY(r.sections)),'{}') AS sections,
      ms.name AS mentor,r.phone,r.state,r.reason,r.created_at
    FROM staff_join_request r JOIN "user" u ON u.id=r.account_id
    LEFT JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id)
    LEFT JOIN section ms ON (ms.institution_id,ms.id)=(r.institution_id,r.mentor_section_id)
    WHERE r.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
      AND (r.state='pending' OR r.decided_at > clock_timestamp()-interval '30 days')
    ORDER BY (r.state='pending') DESC, r.created_at LIMIT 300`, [scope.institution, scope.account])).rows;
}

// cache(): the menu's badge and the office's home ask for it in the same render.
export const pendingStaffCount = cache(async function pendingStaffCount(scope: Scope) {
  if (scope.role !== "admin") return 0;
  return (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM staff_join_request WHERE institution_id=$1 AND state='pending'", [scope.institution])).rows[0].n;
});

const decision = z.object({ requests: z.array(z.uuid()).min(1).max(100), decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(300).optional(),
  subjects: z.array(z.uuid()).max(200).default([]) });

/** The office approves or rejects one or many requests; all succeed or none do. */
export function decideStaffRequests(scope: Scope, raw: unknown) {
  const input = decision.parse(raw);
  if (input.decision === "rejected" && !input.reason) throw new WorkflowError("Give a reason the person will see.", { reason: "Give a reason the person will see." });
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    const { rowCount: admin } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!admin) throw stale();
    let done = 0, already = 0;
    const assigned = new Set<string>();
    for (const id of [...new Set(input.requests)].sort()) {
      const { rows: [r] } = await client.query<{ state: string; decided_by: string | null; account_id: string; role: StaffJoinRole; department_id: string | null; sections: string[];
        mentor_section_id: string | null; phone: string | null; name: string }>(`SELECT state,decided_by,account_id,role,department_id,sections,mentor_section_id,phone,name
        FROM staff_join_request WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, id]);
      if (!r) throw stale();
      // A second press, or the same answer from somebody else a moment ago: it stands, and nothing is written twice.
      if (r.state === input.decision && (r.state === "approved" || r.decided_by === scope.account)) { already++; continue; }
      if (r.state !== "pending") throw new WorkflowError(`${r.name} was already ${r.state} by somebody else, so nothing here was changed. Refresh and try again.`);
      if (input.decision === "rejected") {
        await client.query("UPDATE staff_join_request SET state='rejected',reason=$3,decided_by=$4,decided_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
          [scope.institution, id, input.reason, scope.account]);
        await audit(client, scope, id, "staff_join.rejected", undefined, r.account_id);
        done++;
        continue;
      }
      await client.query(`INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id,account_id,role,department_id) DO UPDATE SET ended_at=NULL`,
      [scope.institution, r.account_id, r.role, r.role === "hod" ? r.department_id : null]);
      if (r.role === "faculty" && r.sections.length && input.subjects.length) {
        // Teacher of the subjects the office picked, among the current subjects of the classes they asked for. Without a pick
        // they teach nothing yet; the HOD or the office assigns subjects on the class subjects page.
        const { rows } = await client.query<{ offering_id: string }>(`INSERT INTO roster (institution_id,offering_id,account_id,role)
          SELECT o.institution_id,o.id,$2,'faculty' FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) AND c.retired_at IS NULL
            JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
          WHERE o.institution_id=$1 AND o.id=ANY($4::uuid[]) AND o.section_id=ANY($3::uuid[]) AND o.retired_at IS NULL
            AND o.term_id=${newestTerm("$1", "o.section_id")}
          ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL RETURNING offering_id`,
        [scope.institution, r.account_id, r.sections, input.subjects]);
        rows.forEach(row => assigned.add(row.offering_id));
      }
      if (r.role === "faculty" && r.mentor_section_id) await client.query(`INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by)
        VALUES ($1,$2,$3,$4) ON CONFLICT (institution_id,section_id,account_id) DO UPDATE SET ended_at=NULL`, [scope.institution, r.mentor_section_id, r.account_id, scope.account]);
      if (r.phone) await client.query(`INSERT INTO person_detail (institution_id,account_id,phone) VALUES ($1,$2,$3)
        ON CONFLICT (institution_id,account_id) DO UPDATE SET phone=EXCLUDED.phone,updated_at=clock_timestamp()`, [scope.institution, r.account_id, r.phone]);
      // The name they typed becomes their display name if the account still shows only its email.
      await client.query(`UPDATE "user" SET name=$2,"updatedAt"=now() WHERE id=$1 AND (name IS NULL OR btrim(name)='' OR lower(name)=lower(email))`, [r.account_id, r.name]);
      await client.query("UPDATE staff_join_request SET state='approved',decided_by=$3,decided_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
        [scope.institution, id, scope.account]);
      await audit(client, scope, id, "staff_join.approved", undefined, r.account_id);
      done++;
    }
    if (input.decision === "approved" && done && input.subjects.some(subject => !assigned.has(subject)))
      throw new WorkflowError("Choose subjects of the classes the selected teachers asked for.");
    return { done, already };
  });
}
