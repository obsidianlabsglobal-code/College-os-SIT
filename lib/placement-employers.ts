import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// AD-028 (db/232): employer records for placement drives (lib/careers.ts). Employers are records the office keeps, not
// accounts; their contact details are read by the office only. Each placement drive links to one employer, and outcomes per
// employer are counted from the outcomes the office recorded on its drives. Nothing is sent to employers.
const unavailable = () => new WorkflowError("This employer action is unavailable.");
const holds = (role: string) => `EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=$1 AND hm.account_id=$2 AND hm.role='${role}' AND hm.ended_at IS NULL)`;
const outcomes = `count(DISTINCT a.student_id) FILTER (WHERE a.state IN ('submitted','shortlisted','offered','rejected'))::int AS applicants,
  count(DISTINCT a.student_id) FILTER (WHERE a.state IN ('shortlisted','offered'))::int AS shortlisted,
  count(DISTINCT a.student_id) FILTER (WHERE a.state='offered')::int AS offers`;

export type EmployerOutcome = { id: string; name: string; sector: string; drives: { id: string; title: string; deadline: string }[];
  applicants: number; shortlisted: number; offers: number };
export type EmployerContact = { contact_name: string; contact_email: string; contact_phone: string | null };
export type Employer = EmployerOutcome & Partial<EmployerContact>;

/** Current employers with outcomes on their drives. The office also gets contact details; the principal never does. */
export async function placementEmployers(scope: Scope): Promise<Employer[]> {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  const contact = scope.role === "admin" ? "e.contact_name,e.contact_email,e.contact_phone," : "";
  return (await db.query<Employer>(`SELECT e.id,e.name,e.sector,${contact}
      coalesce((SELECT json_agg(json_build_object('id',l.id,'title',l.title,'deadline',to_char(l.deadline,'YYYY-MM-DD')) ORDER BY l.deadline DESC,l.id)
        FROM placement_drive_employer de JOIN opportunity_listing l ON (l.institution_id,l.id)=(de.institution_id,de.listing_id)
        WHERE (de.institution_id,de.employer_id)=(e.institution_id,e.id)),'[]') AS drives,
      (SELECT count(DISTINCT a.student_id) FILTER (WHERE a.state IN ('submitted','shortlisted','offered','rejected')) FROM placement_drive_employer de
        JOIN opportunity_application a ON (a.institution_id,a.listing_id)=(de.institution_id,de.listing_id) WHERE (de.institution_id,de.employer_id)=(e.institution_id,e.id))::int AS applicants,
      (SELECT count(DISTINCT a.student_id) FILTER (WHERE a.state IN ('shortlisted','offered')) FROM placement_drive_employer de
        JOIN opportunity_application a ON (a.institution_id,a.listing_id)=(de.institution_id,de.listing_id) WHERE (de.institution_id,de.employer_id)=(e.institution_id,e.id))::int AS shortlisted,
      (SELECT count(DISTINCT a.student_id) FILTER (WHERE a.state='offered') FROM placement_drive_employer de
        JOIN opportunity_application a ON (a.institution_id,a.listing_id)=(de.institution_id,de.listing_id) WHERE (de.institution_id,de.employer_id)=(e.institution_id,e.id))::int AS offers
    FROM placement_employer e WHERE e.institution_id=$1 AND e.archived_at IS NULL AND ${holds(scope.role)}
    ORDER BY lower(e.name),e.id LIMIT 200`, [scope.institution, scope.account])).rows;
}

/** Outcome totals across all employers, for a quick summary. */
export async function employerOutcomeTotals(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const { rows: [row] } = await db.query<{ applicants: number; shortlisted: number; offers: number }>(`SELECT ${outcomes}
    FROM placement_drive_employer de JOIN placement_employer e ON (e.institution_id,e.id)=(de.institution_id,de.employer_id) AND e.archived_at IS NULL
    JOIN opportunity_application a ON (a.institution_id,a.listing_id)=(de.institution_id,de.listing_id)
    WHERE de.institution_id=$1 AND ${holds(scope.role)}`, [scope.institution, scope.account]);
  return row ?? null;
}

/** Open or recent placement drives the office can link to an employer, with the current link if any. */
export async function linkableDrives(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ id: string; title: string; sponsor: string; deadline: string; employer_id: string | null }>(`SELECT l.id,l.title,l.sponsor,
      to_char(l.deadline,'YYYY-MM-DD') AS deadline,de.employer_id
    FROM opportunity_listing l LEFT JOIN placement_drive_employer de ON (de.institution_id,de.listing_id)=(l.institution_id,l.id)
    WHERE l.institution_id=$1 AND l.kind='placement' AND l.withdrawn_at IS NULL AND ${holds("admin")}
    ORDER BY l.deadline DESC,l.id LIMIT 100`, [scope.institution, scope.account])).rows;
}

const text = (max: number) => z.string().trim().min(1).max(max);
const phone = z.preprocess(value => typeof value === "string" && value.trim() === "" ? null : value ?? null,
  z.string().trim().regex(/^\+?[0-9 ]{7,16}$/, "Enter a phone number of 7 to 16 digits.").nullable());
const email = z.string().trim().max(200).pipe(z.email("Enter a valid email address."));
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), name: text(140), sector: text(80), contactName: text(120), contactEmail: email, contactPhone: phone }),
  z.object({ operation: z.literal("update"), employer: z.uuid(), sector: text(80), contactName: text(120), contactEmail: email, contactPhone: phone }),
  z.object({ operation: z.literal("archive"), employer: z.uuid() }),
  z.object({ operation: z.literal("link"), employer: z.uuid(), listing: z.uuid() }),
]);

export async function changeEmployer(scope: Scope, raw: unknown) {
  const change = input.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    if (change.operation === "create") {
      try {
        const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO placement_employer (institution_id,name,sector,contact_name,contact_email,contact_phone,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, change.name, change.sector, change.contactName, change.contactEmail, change.contactPhone, scope.account]);
        await audit(client, scope, row.id, "employer.recorded");
        return row.id;
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError("An employer with this name is already recorded.");
        throw error;
      }
    }
    const { rows: [employer] } = await client.query(`SELECT 1 FROM placement_employer WHERE institution_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE`,
      [scope.institution, change.employer]);
    if (!employer) throw new WorkflowError("This employer is unavailable or archived.");
    if (change.operation === "update") {
      await client.query(`UPDATE placement_employer SET sector=$3,contact_name=$4,contact_email=$5,contact_phone=$6 WHERE institution_id=$1 AND id=$2`,
        [scope.institution, change.employer, change.sector, change.contactName, change.contactEmail, change.contactPhone]);
      await audit(client, scope, change.employer, "employer.updated");
    } else if (change.operation === "archive") {
      await client.query("UPDATE placement_employer SET archived_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [scope.institution, change.employer]);
      await audit(client, scope, change.employer, "employer.archived");
    } else {
      const { rows: [drive] } = await client.query(`SELECT 1 FROM opportunity_listing WHERE institution_id=$1 AND id=$2 AND kind='placement' AND withdrawn_at IS NULL`,
        [scope.institution, change.listing]);
      if (!drive) throw new WorkflowError("Choose a current placement drive.");
      await client.query(`INSERT INTO placement_drive_employer (institution_id,listing_id,employer_id,linked_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id,listing_id) DO UPDATE SET employer_id=EXCLUDED.employer_id,linked_by=EXCLUDED.linked_by,linked_at=clock_timestamp()`,
      [scope.institution, change.listing, change.employer, scope.account]);
      await audit(client, scope, change.listing, "employer.drive_linked", undefined, undefined);
    }
    return change.employer;
  });
}
