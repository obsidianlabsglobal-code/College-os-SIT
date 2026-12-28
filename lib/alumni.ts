import { z } from "zod";
import type { PoolClient } from "pg";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// CR-026: alumni collaboration. Alumni are records the office manages with the consent it recorded. The office approves
// mentoring and project offers, students request one, and the office approves or declines each pairing. A student sees
// an alum's email only after the office approved their pairing, and only if the alum agreed to share it.
const unavailable = () => new WorkflowError("This alumni action is unavailable.");
const text = (max: number) => z.string().trim().min(1).max(max);
const checkbox = z.preprocess(v => v === "on" || v === true, z.boolean());
const consentCurrent = "a.consent_contact AND a.consent_withdrawn_at IS NULL";

const officeCommand = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("alumni-add"), name: text(140), batch: z.coerce.number().int().min(1950).max(2100), areas: text(300),
    email: z.preprocess(v => v === "" || v === null ? undefined : v, z.email().max(254).optional()),
    consentContact: checkbox, consentShareEmail: checkbox, consentOn: z.preprocess(v => v === "" || v === null ? undefined : v, z.iso.date().optional()) }),
  z.object({ operation: z.literal("alumni-withdraw-consent"), alumni: z.uuid() }),
  z.object({ operation: z.literal("offer-create"), alumni: z.uuid(), kind: z.enum(["mentoring", "project"]), title: text(160), summary: text(2000),
    capacity: z.coerce.number().int().min(1).max(20) }),
  z.object({ operation: z.literal("offer-approve"), offer: z.uuid() }),
  z.object({ operation: z.literal("offer-close"), offer: z.uuid() }),
  z.object({ operation: z.literal("request-decide"), offer: z.uuid(), student: z.string().min(1).max(100), decision: z.enum(["approved", "declined"]), note: text(500) }),
]);
const studentCommand = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("request"), offer: z.uuid(), note: text(600) }),
  z.object({ operation: z.literal("request-withdraw"), offer: z.uuid() }),
]);

async function holds(client: PoolClient, scope: Scope, role: string) {
  const held = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role]);
  if (scope.role !== role || !held.rowCount) throw unavailable();
}

export function changeAlumni(scope: Scope, raw: unknown) {
  if (scope.role !== "admin") throw unavailable();
  const input = officeCommand.parse(raw);
  return transaction(async client => {
    await holds(client, scope, "admin");
    const key = [scope.institution];
    if (input.operation === "alumni-add") {
      if (input.consentShareEmail && !input.consentContact) throw new WorkflowError("Sharing an email needs consent to be contacted first.");
      if (input.consentShareEmail && !input.email) throw new WorkflowError("Enter the email the alum agreed to share.");
      if (input.consentContact && !input.consentOn) throw new WorkflowError("Enter the date the alum gave consent.");
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO alumni_record
          (institution_id,name,batch,areas,contact_email,consent_contact,consent_share_email,consent_recorded_on,created_by)
        SELECT id,$2,$3,$4,$5,$6,$7,$8,$9 FROM institution WHERE id=$1 AND ($8::date IS NULL OR $8::date <= (clock_timestamp() AT TIME ZONE timezone)::date)
        RETURNING id`, [...key, input.name, input.batch, input.areas, input.email ?? null, input.consentContact, input.consentShareEmail,
        input.consentContact ? input.consentOn : null, scope.account]);
      if (!row) throw new WorkflowError("The consent date cannot be in the future.");
      await audit(client, scope, row.id, "alumni.recorded");
      return row.id;
    }
    if (input.operation === "alumni-withdraw-consent") {
      const changed = await client.query(`UPDATE alumni_record SET consent_contact=false,consent_share_email=false,consent_withdrawn_at=clock_timestamp()
        WHERE institution_id=$1 AND id=$2 AND consent_withdrawn_at IS NULL AND consent_contact`, [...key, input.alumni]);
      if (!changed.rowCount) throw new WorkflowError("This alum has no current consent to withdraw.");
      // The alum asked not to be contacted: their offers close and requests still waiting are declined with that reason.
      await client.query(`UPDATE alumni_request r SET state='declined',decided_by=$3,decision_note='The alum is no longer available.',updated_at=clock_timestamp()
        FROM alumni_offer o WHERE (o.institution_id,o.id)=(r.institution_id,r.offer_id) AND r.institution_id=$1 AND o.alumni_id=$2 AND r.state='requested'`,
      [...key, input.alumni, scope.account]);
      await client.query(`UPDATE alumni_offer SET state='closed',closed_at=clock_timestamp() WHERE institution_id=$1 AND alumni_id=$2 AND state<>'closed'`,
        [...key, input.alumni]);
      await audit(client, scope, input.alumni, "alumni.consent_withdrawn");
      return input.alumni;
    }
    if (input.operation === "offer-create") {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO alumni_offer (institution_id,alumni_id,kind,title,summary,capacity,created_by)
        SELECT a.institution_id,a.id,$3,$4,$5,$6,$7 FROM alumni_record a WHERE a.institution_id=$1 AND a.id=$2 AND ${consentCurrent}
        RETURNING id`, [...key, input.alumni, input.kind, input.title, input.summary, input.capacity, scope.account]);
      if (!row) throw new WorkflowError("Only an alum who agreed to be contacted can offer mentoring or a project.");
      await audit(client, scope, row.id, "alumni.offer_created");
      return row.id;
    }
    if (input.operation === "offer-approve") {
      const approved = await client.query(`UPDATE alumni_offer o SET state='approved',approved_by=$3,approved_at=clock_timestamp()
        FROM alumni_record a WHERE (a.institution_id,a.id)=(o.institution_id,o.alumni_id) AND o.institution_id=$1 AND o.id=$2 AND o.state='draft' AND ${consentCurrent}`,
      [...key, input.offer, scope.account]);
      if (!approved.rowCount) throw new WorkflowError("Only a draft offer from an alum with current consent can be approved.");
      await audit(client, scope, input.offer, "alumni.offer_approved");
      return input.offer;
    }
    if (input.operation === "offer-close") {
      const closed = await client.query(`UPDATE alumni_offer SET state='closed',closed_at=clock_timestamp() WHERE institution_id=$1 AND id=$2 AND state<>'closed'`,
        [...key, input.offer]);
      if (!closed.rowCount) throw new WorkflowError("This offer is already closed.");
      await audit(client, scope, input.offer, "alumni.offer_closed");
      return input.offer;
    }
    const { rows: [offer] } = await client.query<{ capacity: number; available: boolean }>(`SELECT o.capacity,(o.state='approved' AND ${consentCurrent}) AS available
      FROM alumni_offer o JOIN alumni_record a ON (a.institution_id,a.id)=(o.institution_id,o.alumni_id)
      WHERE o.institution_id=$1 AND o.id=$2 FOR UPDATE OF o`, [...key, input.offer]);
    const { rows: [request] } = await client.query<{ state: string }>(`SELECT state FROM alumni_request WHERE institution_id=$1 AND offer_id=$2 AND student_id=$3 FOR UPDATE`,
      [...key, input.offer, input.student]);
    if (!offer || !request || request.state !== "requested") throw new WorkflowError("This request is unavailable or already decided.");
    if (input.decision === "approved") {
      if (!offer.available) throw new WorkflowError("This offer is closed, so the pairing cannot be approved.");
      const { rows: [{ taken }] } = await client.query<{ taken: number }>(`SELECT count(*)::int AS taken FROM alumni_request
        WHERE institution_id=$1 AND offer_id=$2 AND state='approved'`, [...key, input.offer]);
      if (taken >= offer.capacity) throw new WorkflowError("All places on this offer are taken.");
    }
    await client.query(`UPDATE alumni_request SET state=$4,decided_by=$5,decision_note=$6,updated_at=clock_timestamp()
      WHERE institution_id=$1 AND offer_id=$2 AND student_id=$3`, [...key, input.offer, input.student, input.decision, scope.account, input.note]);
    await audit(client, scope, input.offer, `alumni.request_${input.decision}`, undefined, input.student);
    return input.offer;
  });
}

export function changeAlumniRequest(scope: Scope, raw: unknown) {
  if (scope.role !== "student") throw unavailable();
  const input = studentCommand.parse(raw);
  return transaction(async client => {
    await holds(client, scope, "student");
    const key = [scope.institution, input.offer, scope.account];
    if (input.operation === "request") {
      const { rows: [offer] } = await client.query(`SELECT 1 FROM alumni_offer o JOIN alumni_record a ON (a.institution_id,a.id)=(o.institution_id,o.alumni_id)
        WHERE o.institution_id=$1 AND o.id=$2 AND o.state='approved' AND ${consentCurrent} FOR SHARE OF o`, [scope.institution, input.offer]);
      if (!offer) throw new WorkflowError("This offer is closed or unavailable.");
      const saved = await client.query(`INSERT INTO alumni_request (institution_id,offer_id,student_id,note) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id,offer_id,student_id) DO UPDATE SET note=EXCLUDED.note,state='requested',decided_by=NULL,decision_note=NULL,
          created_at=clock_timestamp(),updated_at=clock_timestamp() WHERE alumni_request.state='withdrawn'`, [...key, input.note]);
      if (!saved.rowCount) throw new WorkflowError("You already asked for this offer.");
      await audit(client, scope, input.offer, "alumni.requested");
      return input.offer;
    }
    const withdrawn = await client.query(`UPDATE alumni_request SET state='withdrawn',updated_at=clock_timestamp()
      WHERE institution_id=$1 AND offer_id=$2 AND student_id=$3 AND state IN ('requested','approved')`, key);
    if (!withdrawn.rowCount) throw new WorkflowError("This request can no longer be withdrawn.");
    await audit(client, scope, input.offer, "alumni.request_withdrawn");
    return input.offer;
  });
}

export type AlumniOffer = { id: string; kind: string; title: string; summary: string; alum: string; batch: number; areas: string; places_left: number;
  my_state: string | null; decision_note: string | null; email: string | null; open: boolean };
/** Approved offers from alumni with current consent, plus any offer the student already asked for. The email appears only for
 * the student's own approved pairing, only while the alum's consent to share it stands. */
export async function alumniOffers(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<AlumniOffer>(`SELECT o.id,o.kind,o.title,o.summary,a.name AS alum,a.batch,a.areas,
      greatest(o.capacity - (SELECT count(*) FROM alumni_request x WHERE x.institution_id=o.institution_id AND x.offer_id=o.id AND x.state='approved'),0)::int AS places_left,
      r.state AS my_state,r.decision_note,
      CASE WHEN r.state='approved' AND a.consent_share_email AND ${consentCurrent} THEN a.contact_email END AS email,
      (o.state='approved' AND ${consentCurrent}) AS open
    FROM alumni_offer o JOIN alumni_record a ON (a.institution_id,a.id)=(o.institution_id,o.alumni_id)
    LEFT JOIN alumni_request r ON (r.institution_id,r.offer_id)=(o.institution_id,o.id) AND r.student_id=$2
    WHERE o.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
      AND ((o.state='approved' AND ${consentCurrent}) OR r.student_id IS NOT NULL)
    ORDER BY (o.state='approved' AND ${consentCurrent}) DESC,o.approved_at DESC NULLS LAST,o.id LIMIT 100`, [scope.institution, scope.account])).rows;
}

export type AlumniRecord = { id: string; name: string; batch: number; areas: string; email: string | null; consent_contact: boolean; consent_share_email: boolean;
  consent_recorded_on: string | null; withdrawn: boolean; offers: { id: string; kind: string; title: string; state: string; capacity: number; approved: number }[] };
export async function alumniRecords(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<AlumniRecord>(`SELECT a.id,a.name,a.batch,a.areas,a.contact_email AS email,a.consent_contact,a.consent_share_email,
      to_char(a.consent_recorded_on,'YYYY-MM-DD') AS consent_recorded_on,a.consent_withdrawn_at IS NOT NULL AS withdrawn,
      COALESCE((SELECT json_agg(json_build_object('id',o.id,'kind',o.kind,'title',o.title,'state',o.state,'capacity',o.capacity,
        'approved',(SELECT count(*) FROM alumni_request x WHERE x.institution_id=o.institution_id AND x.offer_id=o.id AND x.state='approved')) ORDER BY o.created_at,o.id)
        FROM alumni_offer o WHERE o.institution_id=a.institution_id AND o.alumni_id=a.id),'[]'::json) AS offers
    FROM alumni_record a WHERE a.institution_id=$1
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY lower(a.name),a.id LIMIT 200`, [scope.institution, scope.account])).rows;
}

export type AlumniRequest = { offer_id: string; title: string; alum: string; student_id: string; student: string; note: string; state: string; decision_note: string | null };
export async function alumniRequests(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<AlumniRequest>(`SELECT r.offer_id,o.title,a.name AS alum,r.student_id,${studentName("$1", "u.id", "u.name")} AS student,r.note,r.state,r.decision_note
    FROM alumni_request r JOIN alumni_offer o ON (o.institution_id,o.id)=(r.institution_id,r.offer_id)
    JOIN alumni_record a ON (a.institution_id,a.id)=(o.institution_id,o.alumni_id) JOIN "user" u ON u.id=r.student_id
    WHERE r.institution_id=$1 AND r.state IN ('requested','approved','declined')
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY CASE r.state WHEN 'requested' THEN 0 ELSE 1 END,r.created_at,r.offer_id,r.student_id LIMIT 200`, [scope.institution, scope.account])).rows;
}

export const alumniRequestLabel: Record<string, string> = { requested: "Waiting for the office", approved: "Pairing approved", declined: "Declined", withdrawn: "Withdrawn" };
export const alumniOfferLabel: Record<string, string> = { draft: "Draft, not visible to students", approved: "Approved", closed: "Closed" };
export const alumniKindLabel: Record<string, string> = { mentoring: "Mentoring", project: "Project" };
