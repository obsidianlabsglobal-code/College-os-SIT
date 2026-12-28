import type { PoolClient } from "pg";
import { db } from "./db";
import type { Scope } from "./scope";
import { phaseOrder, semesterJoin } from "./semester-dates";
import { WorkflowError } from "./assignments";

// Study materials (10 Dec): any staff member who has a stake in a class's subject can share notes, slides, question papers
// and other files with that class; every student of the subject sees and downloads them. Built on the existing versioned
// course materials (course_resource, SA-018), so a file added here also shows on the subject's page and the other way round.
//
// Who may add, update or withdraw a subject's material:
// - a teacher of that subject (active faculty roster),
// - the HOD of the subject's department,
// - the principal or the college office (any subject in the college).
// Who may read: everyone who may add, plus the subject's own students (active student roster).
// Parameters: $1 institution, $2 account, $3 role; the offering is aliased o.
export const manageableSql = `(
  ($3='faculty' AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=o.institution_id AND r.offering_id=o.id AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL))
  OR ($3='hod' AND EXISTS (SELECT 1 FROM course hc JOIN membership h ON h.institution_id=hc.institution_id AND h.department_id=hc.department_id
    WHERE (hc.institution_id,hc.id)=(o.institution_id,o.course_id) AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL))
  OR ($3 IN ('admin','principal') AND EXISTS (SELECT 1 FROM membership a
    WHERE a.institution_id=o.institution_id AND a.account_id=$2 AND a.role=$3 AND a.ended_at IS NULL)))`;
export const readableSql = `(${manageableSql}
  OR ($3='student' AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=o.institution_id AND r.offering_id=o.id AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL)))`;

const unavailable = () => new WorkflowError("This action is unavailable.");

/** Throws unless the actor may add or change materials of this class's subject. Locks nothing; the insert re-checks the offering. */
export async function requireManage(client: PoolClient, scope: Scope, offering: string) {
  const { rowCount } = await client.query(`SELECT 1 FROM offering o WHERE o.institution_id=$1 AND o.id=$4 AND o.retired_at IS NULL AND ${manageableSql}`,
    [scope.institution, scope.account, scope.role, offering]);
  if (!rowCount) throw unavailable();
}

export type MaterialTarget = { id: string; subject: string; section: string; term: string; students: number };

/** The class subjects this person may share materials with, for the upload form (current subjects only). */
export async function materialTargets(scope: Scope): Promise<MaterialTarget[]> {
  if (!["faculty", "hod", "admin", "principal"].includes(scope.role)) return [];
  return (await db.query<MaterialTarget>(`SELECT o.id,c.name AS subject,s.name AS section,t.name AS term,
      (SELECT count(*)::int FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=o.institution_id AND r.offering_id=o.id AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL) AS students
    FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) ${semesterJoin("o")}
    WHERE o.institution_id=$1 AND o.retired_at IS NULL AND c.retired_at IS NULL AND ${manageableSql}
    ORDER BY ${phaseOrder("w.phase")},s.name,c.name,o.id`, [scope.institution, scope.account, scope.role])).rows;
}

export type StudyMaterial = { id: string; offering: string; title: string; subject: string; section: string; version: number;
  filename: string; mime: string; size: number; note: string | null; uploaded_at: Date; added_by: string; manage: boolean };

/** Every material this person may read, newest first. Filters: one class (section name) or one subject offering. */
export async function studyMaterials(scope: Scope, filter: { offering?: string; section?: string; limit?: number } = {}): Promise<StudyMaterial[]> {
  return (await db.query<StudyMaterial>(`SELECT cr.id,o.id AS offering,cr.title,c.name AS subject,s.name AS section,v.version,v.filename,v.mime,
      octet_length(v.bytes) AS size,v.note,v.uploaded_at,coalesce(nullif(btrim(u.name),''),'A staff member') AS added_by,${manageableSql} AS manage
    FROM course_resource cr JOIN offering o ON (o.institution_id,o.id)=(cr.institution_id,cr.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN LATERAL (SELECT version,filename,mime,bytes,note,uploaded_at,uploaded_by FROM course_resource_version x
      WHERE (x.institution_id,x.resource_id)=(cr.institution_id,cr.id) ORDER BY version DESC LIMIT 1) v ON true
    LEFT JOIN "user" u ON u.id=v.uploaded_by
    WHERE cr.institution_id=$1 AND cr.withdrawn_at IS NULL AND ${readableSql}
      AND ($4::uuid IS NULL OR o.id=$4) AND ($5::text IS NULL OR s.name=$5)
    ORDER BY v.uploaded_at DESC,cr.id LIMIT $6`,
  [scope.institution, scope.account, scope.role, filter.offering ?? null, filter.section ?? null, Math.min(filter.limit ?? 500, 500)])).rows;
}

/** Tells the subject's students about a new material in their inbox (one item each; never the person who added it). */
export async function notifyStudents(client: PoolClient, scope: Scope, resource: string, eventId: string) {
  await client.query(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
    SELECT cr.institution_id,r.account_id,$3::bigint,'material',cr.id,left('New study material: '||cr.title||' · '||c.name,300)
    FROM course_resource cr JOIN offering o ON (o.institution_id,o.id)=(cr.institution_id,cr.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN roster r ON r.institution_id=o.institution_id AND r.offering_id=o.id AND r.role='student' AND r.ended_at IS NULL
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NULL
    WHERE cr.institution_id=$1 AND cr.id=$2 AND r.account_id<>$4 ON CONFLICT DO NOTHING`, [scope.institution, resource, eventId, scope.account]);
}

export const fileSize = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
export const fileKind = (mime: string, filename: string) => {
  if (mime === "application/pdf") return "PDF";
  if (mime.includes("word")) return "Word";
  if (mime.includes("sheet") || mime.includes("excel") || mime === "text/csv") return "Excel";
  if (mime.includes("presentation") || mime.includes("powerpoint")) return "Slides";
  if (mime.startsWith("image/")) return "Photo";
  return filename.split(".").pop()?.toUpperCase() ?? "File";
};
