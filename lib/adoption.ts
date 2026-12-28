import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { notSuspendedSql } from "./suspension-sql";
import type { Role, Scope } from "./scope";
import { studentName } from "./student-name";

// ID-013: institution adoption and onboarding. The office records, per area of college work, whether NEXUS replaces the
// current system, integrates with it, overlays on it (beside it, read-only) or waits; the named institutional owner
// confirms it from their own account. The office also records staff training sessions and attendance, and answers the
// help requests staff raise. A changed decision is a new version; earlier versions stay as history.
export const adoptionAreas = ["attendance", "timetable", "fees", "transport", "notices", "examinations", "library"] as const;
export const adoptionChoices = ["replace", "integrate", "overlay", "not_now"] as const;
export type AdoptionArea = (typeof adoptionAreas)[number];
export type AdoptionChoice = (typeof adoptionChoices)[number];
export const staffRoles: Role[] = ["faculty", "hod", "principal", "admin"];
export const areaLabels: Record<AdoptionArea, string> = { attendance: "Attendance", timetable: "Timetable", fees: "Fees", transport: "Transport",
  notices: "Notices", examinations: "Examinations", library: "Library" };
export const choiceLabels: Record<AdoptionChoice, string> = { replace: "Replace the current system", integrate: "Integrate with the current system",
  overlay: "Overlay: NEXUS beside it, read-only", not_now: "Not now" };

const unavailable = () => new WorkflowError("This adoption record is unavailable or has already changed.");
const accountId = z.string().min(1).max(100);
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("decide"), area: z.enum(adoptionAreas), choice: z.enum(adoptionChoices),
    system: z.string().trim().max(120).optional().transform(v => v || undefined), owner: accountId, reason: z.string().trim().min(1).max(500) }),
  z.object({ operation: z.literal("confirm"), decision: z.uuid() }),
  z.object({ operation: z.literal("session"), topic: z.string().trim().min(1).max(160), day: z.iso.date(), runBy: z.string().trim().min(1).max(120),
    members: z.array(accountId).min(1).max(200).transform(list => [...new Set(list)]) }),
  z.object({ operation: z.literal("attendance"), session: z.uuid(), member: accountId, attendance: z.enum(["attended", "missed"]) }),
  z.object({ operation: z.literal("request"), body: z.string().trim().min(1).max(300) }),
  z.object({ operation: z.literal("answer"), request: z.uuid(), answer: z.string().trim().min(1).max(300) }),
]);
export type AdoptionInput = z.input<typeof input>;

// SQL: the account (an SQL expression) is a current, unsuspended staff member of the college in $1.
const staffMember = (account: string) => `SELECT 1 FROM membership sm WHERE sm.institution_id=$1 AND sm.account_id=${account}
  AND sm.role IN ('faculty','hod','principal','admin') AND sm.ended_at IS NULL AND ${notSuspendedSql("sm.institution_id", "sm.account_id")}`;
// SQL: the signed-in account ($2) holds the signed-in role ($3) in the college ($1) now.
const signedIn = `SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
  AND ${notSuspendedSql("m.institution_id", "m.account_id")}`;

export async function changeAdoption(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  const office = ["decide", "session", "attendance", "answer"].includes(x.operation);
  if (office ? scope.role !== "admin" : !staffRoles.includes(scope.role)) throw unavailable();
  return transaction(async client => {
    const { institution, account } = scope;
    if (!(await client.query(signedIn + " FOR SHARE OF m", [institution, account, scope.role])).rowCount) throw unavailable();
    if (x.operation === "decide") {
      if (!(await client.query(staffMember("$2") + " FOR SHARE OF sm", [institution, x.owner])).rowCount)
        throw new WorkflowError("Choose an owner who is a current staff member, teacher, department head, principal or office member of this college.");
      // The next version of the area; a concurrent decision on the same area loses on the unique version and retries by hand.
      const { rows: [row] } = await client.query<{ id: string; version: number }>(`INSERT INTO adoption_decision
          (institution_id,area,version,choice,current_system,owner_id,reason,decided_by)
        SELECT $1,$2,coalesce(max(version),0)+1,$3,$4,$5,$6,$7 FROM adoption_decision WHERE institution_id=$1 AND area=$2
        ON CONFLICT DO NOTHING RETURNING id,version`, [institution, x.area, x.choice, x.system ?? null, x.owner, x.reason, account]);
      if (!row) throw new WorkflowError("This area changed at the same moment. Refresh and record the decision again.");
      await audit(client, scope, row.id, "adoption.decide", row.version, x.owner);
      return row.id;
    }
    if (x.operation === "confirm") {
      // Only the named owner confirms, only the decision in force, and only once.
      const { rows: [row] } = await client.query<{ version: number }>(`SELECT d.version FROM adoption_decision d WHERE d.institution_id=$1 AND d.id=$2
          AND d.owner_id=$3 AND d.confirmed_at IS NULL
          AND d.version=(SELECT max(v.version) FROM adoption_decision v WHERE v.institution_id=d.institution_id AND v.area=d.area)
        FOR UPDATE`, [institution, x.decision, account]);
      if (!row) throw unavailable();
      await client.query("UPDATE adoption_decision SET confirmed_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [institution, x.decision]);
      await audit(client, scope, x.decision, "adoption.confirm", row.version);
      return x.decision;
    }
    if (x.operation === "session") {
      const { rows: eligible } = await client.query<{ account_id: string }>(`SELECT DISTINCT sm.account_id FROM membership sm WHERE sm.institution_id=$1
          AND sm.account_id=ANY($2) AND sm.role IN ('faculty','hod','principal','admin') AND sm.ended_at IS NULL
          AND ${notSuspendedSql("sm.institution_id", "sm.account_id")}`, [institution, x.members]);
      if (eligible.length !== x.members.length) throw new WorkflowError("Invite only current staff members of this college.");
      const { rows: [session] } = await client.query<{ id: string }>(`INSERT INTO training_session (institution_id,topic,held_on,run_by,created_by)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`, [institution, x.topic, x.day, x.runBy, account]);
      await client.query(`INSERT INTO training_invitation (institution_id,session_id,member_id) SELECT $1,$2,unnest($3::text[])`, [institution, session.id, x.members]);
      await audit(client, scope, session.id, "training.session");
      return session.id;
    }
    if (x.operation === "attendance") {
      const { rowCount } = await client.query(`UPDATE training_invitation SET attendance=$4,marked_by=$5,marked_at=clock_timestamp()
        WHERE institution_id=$1 AND session_id=$2 AND member_id=$3`, [institution, x.session, x.member, x.attendance, account]);
      if (!rowCount) throw unavailable();
      await audit(client, scope, x.session, "training.attendance", undefined, x.member);
      return x.session;
    }
    if (x.operation === "request") {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO staff_support_request (institution_id,requester_id,body)
        VALUES ($1,$2,$3) RETURNING id`, [institution, account, x.body]);
      await audit(client, scope, row.id, "support.request");
      return row.id;
    }
    const { rows: [row] } = await client.query<{ requester_id: string }>(`UPDATE staff_support_request SET answer=$3,answered_by=$4,answered_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2 AND answer IS NULL RETURNING requester_id`, [institution, x.request, x.answer, account]);
    if (!row) throw unavailable();
    await audit(client, scope, x.request, "support.answer", undefined, row.requester_id);
    return x.request;
  });
}

export type AdoptionDecision = { id: string; area: AdoptionArea; version: number; choice: AdoptionChoice; current_system: string | null; owner_id: string;
  owner: string; reason: string; decided_by: string; decided_at: Date; confirmed_at: Date | null; current: boolean };
export type TrainingInvitation = { session_id: string; topic: string; held_on: string; run_by: string; member_id: string; member: string;
  attendance: "attended" | "missed" | null };
export type SupportRequest = { id: string; requester: string; body: string; created_at: Date; answer: string | null; answered_by: string | null; answered_at: Date | null };

const decisionColumns = `d.id,d.area,d.version,d.choice,d.current_system,d.owner_id,ou.name AS owner,d.reason,du.name AS decided_by,d.decided_at,d.confirmed_at,
  d.version=(SELECT max(v.version) FROM adoption_decision v WHERE v.institution_id=d.institution_id AND v.area=d.area) AS current
  FROM adoption_decision d JOIN "user" ou ON ou.id=d.owner_id JOIN "user" du ON du.id=d.decided_by`;
const invitationColumns = `t.session_id,s.topic,to_char(s.held_on,'YYYY-MM-DD') AS held_on,s.run_by,t.member_id,mu.name AS member,t.attendance
  FROM training_invitation t JOIN training_session s ON (s.institution_id,s.id)=(t.institution_id,t.session_id) JOIN "user" mu ON mu.id=t.member_id`;
const requestColumns = `r.id,${studentName("r.institution_id", "ru.id", "ru.name")} AS requester,r.body,r.created_at,r.answer,au.name AS answered_by,r.answered_at
  FROM staff_support_request r JOIN "user" ru ON ru.id=r.requester_id LEFT JOIN "user" au ON au.id=r.answered_by`;

/** Office view: every decision with its history, every session with attendance, every help request, and the staff to pick from. */
export async function adoptionOffice(scope: Scope) {
  if (scope.role !== "admin") return null;
  const params = [scope.institution, scope.account, scope.role];
  const [allowed, decisions, invitations, requests, staff] = await Promise.all([
    db.query(signedIn, params),
    db.query<AdoptionDecision>(`SELECT ${decisionColumns} WHERE d.institution_id=$1 AND EXISTS (${signedIn}) ORDER BY d.area,d.version DESC`, params),
    db.query<TrainingInvitation>(`SELECT ${invitationColumns} WHERE t.institution_id=$1 AND EXISTS (${signedIn})
      ORDER BY s.held_on DESC,s.created_at DESC,s.id,mu.name,t.member_id LIMIT 1000`, params),
    db.query<SupportRequest>(`SELECT ${requestColumns} WHERE r.institution_id=$1 AND EXISTS (${signedIn})
      ORDER BY (r.answer IS NULL) DESC,r.created_at DESC,r.id LIMIT 100`, params),
    db.query<{ id: string; name: string; roles: string[] }>(`SELECT u.id,u.name,array_agg(DISTINCT sm.role ORDER BY sm.role) AS roles
      FROM membership sm JOIN "user" u ON u.id=sm.account_id WHERE sm.institution_id=$1 AND sm.role IN ('faculty','hod','principal','admin') AND sm.ended_at IS NULL
        AND ${notSuspendedSql("sm.institution_id", "sm.account_id")} AND EXISTS (${signedIn}) GROUP BY u.id,u.name ORDER BY u.name,u.id`, params),
  ]);
  if (!allowed.rowCount) return null;
  return { decisions: decisions.rows, invitations: invitations.rows, requests: requests.rows, staff: staff.rows };
}

/** A staff member's own view: decisions in force that name them as owner, their own training invitations and their own help requests. */
export async function myAdoption(scope: Scope) {
  if (!staffRoles.includes(scope.role)) return null;
  const params = [scope.institution, scope.account, scope.role];
  const [allowed, decisions, invitations, requests] = await Promise.all([
    db.query(signedIn, params),
    db.query<AdoptionDecision>(`SELECT * FROM (SELECT ${decisionColumns} WHERE d.institution_id=$1 AND d.owner_id=$2 AND EXISTS (${signedIn})) x
      WHERE x.current ORDER BY (x.confirmed_at IS NULL) DESC,x.area`, params),
    db.query<TrainingInvitation>(`SELECT ${invitationColumns} WHERE t.institution_id=$1 AND t.member_id=$2 AND EXISTS (${signedIn})
      ORDER BY s.held_on DESC,s.id LIMIT 100`, params),
    db.query<SupportRequest>(`SELECT ${requestColumns} WHERE r.institution_id=$1 AND r.requester_id=$2 AND EXISTS (${signedIn})
      ORDER BY r.created_at DESC,r.id LIMIT 50`, params),
  ]);
  if (!allowed.rowCount) return null;
  return { decisions: decisions.rows, invitations: invitations.rows, requests: requests.rows };
}
