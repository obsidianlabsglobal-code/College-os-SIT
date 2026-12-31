import { z } from "zod";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { tellDeciders } from "./waiting";
import { WorkflowError } from "./assignments";
import type { Upload } from "./files";
import { studentName } from "./student-name";
import { stale } from "./workflow-error";

// VTU degree requirements a student records and staff check (10 Dec): AICTE activity points (100 for the degree, 75 for lateral
// entry, 50 for transfer into the 5th semester; VTU 2022 regulation 6.9.1) and internships and projects (22OB 3.2.3, 7.5).
// The student adds an entry with proof. A teacher of theirs, their class mentor, their HOD, the principal or the office approves
// it (an activity with the points awarded) or sends it back with a reason. Only those people and the student see an entry.

export type Kind = "activity" | "internship" | "mini_project" | "project";
export const kindNames: Record<Kind, string> = { activity: "Activity", internship: "Internship", mini_project: "Mini project", project: "Final-year project" };
// AICTE's activity groups (AICTE Activity Point Programme). Points per activity follow VTU and AICTE guidance; the checker confirms them.
export const activityCategories = ["Tree plantation and environment", "Water and energy conservation", "Swachh Bharat and cleanliness",
  "Helping local schools and literacy", "Digital literacy", "Health, hygiene and blood donation", "Rural development and village adoption",
  "Women empowerment and social awareness", "Disaster management and relief", "NSS, NCC or Unnat Bharat", "Sports, arts and cultural service",
  "Entrepreneurship and innovation", "Other community service"] as const;
export const internshipCategories = ["Industry internship", "Research internship", "Virtual internship", "Rural or social internship",
  "Mini project", "Final-year project"] as const;

// Students this person may check, as a SQL condition on a student account column. $1 institution, $2 account, $3 role.
export const checks = (student: string) => `(
  ($3='faculty' AND EXISTS (SELECT 1 FROM membership fm WHERE fm.institution_id=$1 AND fm.account_id=$2 AND fm.role='faculty' AND fm.ended_at IS NULL)
    AND (EXISTS (SELECT 1 FROM roster s JOIN roster f ON (f.institution_id,f.offering_id)=(s.institution_id,s.offering_id)
        AND f.role='faculty' AND f.account_id=$2 AND f.ended_at IS NULL
      WHERE s.institution_id=$1 AND s.account_id=${student} AND s.role='student' AND s.ended_at IS NULL)
    OR EXISTS (SELECT 1 FROM roster s JOIN offering so ON (so.institution_id,so.id)=(s.institution_id,s.offering_id)
      JOIN section_mentor sm ON sm.institution_id=so.institution_id AND sm.section_id=so.section_id AND sm.account_id=$2 AND sm.ended_at IS NULL
      WHERE s.institution_id=$1 AND s.account_id=${student} AND s.role='student' AND s.ended_at IS NULL)))
  OR ($3='hod' AND EXISTS (SELECT 1 FROM roster s JOIN offering so ON (so.institution_id,so.id)=(s.institution_id,s.offering_id)
      JOIN course sc ON (sc.institution_id,sc.id)=(so.institution_id,so.course_id)
      JOIN membership h ON h.institution_id=sc.institution_id AND h.department_id=sc.department_id AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL
      WHERE s.institution_id=$1 AND s.account_id=${student} AND s.role='student' AND s.ended_at IS NULL))
  OR ($3 IN ('admin','principal') AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role=$3 AND a.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership sm2 WHERE sm2.institution_id=$1 AND sm2.account_id=${student} AND sm2.role='student')))`;

const unavailable = stale;
const isStudent = async (scope: Scope) => scope.role === "student" && (await db.query(
  "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL", [scope.institution, scope.account])).rowCount === 1;
const proofTypes = ["application/pdf", "image/jpeg", "image/png", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/msword"];

const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => z.string().trim().max(max).optional().transform(v => v || null);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const entryInput = z.object({
  kind: z.enum(["activity", "internship", "mini_project", "project"]),
  category: text(80), title: text(160), organisation: optional(160), guide: optional(120),
  started_on: day, ended_on: day.optional().or(z.literal("")).transform(v => v || null),
  hours: z.coerce.number().int().min(1).max(2000).optional().or(z.literal("")).transform(v => v === "" ? undefined : v),
  points: z.coerce.number().int().min(1).max(100).optional().or(z.literal("")).transform(v => v === "" ? undefined : v),
  details: optional(2000),
});

/** A student adds an activity, internship or project. Activities need a certificate or photo and the points they claim. */
export async function addEntry(scope: Scope, raw: unknown, proof: Upload | null) {
  const input = entryInput.parse(raw);
  if (!(await isStudent(scope))) throw unavailable();
  if (input.ended_on && input.ended_on < input.started_on) throw new WorkflowError("The end date is before the start date.");
  if (input.kind === "activity" && !input.points) throw new WorkflowError("Enter the activity points you are claiming.");
  if (input.kind === "activity" && !proof) throw new WorkflowError("Attach the certificate or a photo of the activity.");
  if (proof && !proofTypes.includes(proof.mime)) throw new WorkflowError("Attach a PDF, a JPG or PNG photo, or a Word file.");
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO student_record_entry (institution_id,student_id,kind,category,title,
        organisation,guide,started_on,ended_on,hours,points_claimed,details,proof_filename,proof_mime,proof_bytes)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8::date,$9::date,$10,$11,$12,$13,$14,$15 FROM institution i
      WHERE i.id=$1 AND $8::date <= (clock_timestamp() AT TIME ZONE i.timezone)::date + 366 RETURNING id`,
    [scope.institution, scope.account, input.kind, input.category, input.title, input.organisation, input.guide, input.started_on, input.ended_on,
      input.hours ?? null, input.kind === "activity" ? input.points : null, input.details, proof?.filename ?? null, proof?.mime ?? null, proof?.bytes ?? null]);
    if (!row) throw new WorkflowError("Check the dates.");
    await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id) VALUES ($1,$2,$3,'student_record.added',$2)",
      [scope.institution, scope.account, row.id]);
    await tellDeciders(client, scope.institution, scope.account, row.id, "student_record.added");
    return row.id;
  });
}

/** The student takes back an entry nobody has approved yet. */
export async function withdrawEntry(scope: Scope, id: string) {
  const entry = z.uuid().parse(id);
  return transaction(async client => {
    const { rowCount } = await client.query(`UPDATE student_record_entry SET state='withdrawn'
      WHERE institution_id=$1 AND id=$2 AND student_id=$3 AND state IN ('submitted','returned')`, [scope.institution, entry, scope.account]);
    if (!rowCount || scope.role !== "student") throw unavailable();
    await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id) VALUES ($1,$2,$3,'student_record.withdrawn',$2)",
      [scope.institution, scope.account, entry]);
  });
}

const decisionInput = z.object({ id: z.uuid(), decision: z.enum(["approve", "return"]),
  points: z.coerce.number().int().min(0).max(100).optional().or(z.literal("")).transform(v => v === "" ? undefined : v), note: optional(500) });

/** A teacher, class mentor, HOD, the principal or the office approves an entry (an activity with the points awarded) or returns it. */
export async function decideEntry(scope: Scope, raw: unknown) {
  const input = decisionInput.parse(raw);
  if (input.decision === "return" && !input.note) throw new WorkflowError("Say what the student should fix.");
  return transaction(async client => {
    const { rows: [entry] } = await client.query<{ kind: Kind; student_id: string; points_claimed: number | null }>(
      `SELECT e.kind,e.student_id,e.points_claimed FROM student_record_entry e
       WHERE e.institution_id=$1 AND e.id=$4 AND e.state='submitted' AND e.student_id<>$2 AND ${checks("e.student_id")} FOR UPDATE OF e`,
      [scope.institution, scope.account, scope.role, input.id]);
    if (!entry) throw unavailable();
    const points = entry.kind === "activity" && input.decision === "approve" ? input.points ?? entry.points_claimed : null;
    await client.query(`UPDATE student_record_entry SET state=$3,points_awarded=$4,decided_by=$5,decided_at=clock_timestamp(),decision_note=$6
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.id, input.decision === "approve" ? "approved" : "returned", points, scope.account, input.note]);
    const { rows: [event] } = await client.query<{ id: string }>(`INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`, [scope.institution, scope.account, input.id, `student_record.${input.decision === "approve" ? "approved" : "returned"}`, entry.student_id]);
    await client.query(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
      SELECT $1,$2,$3::bigint,'student_record',$4,left($5,300)`, [scope.institution, entry.student_id, event.id, input.id,
      input.decision === "approve" ? (points != null ? `Activity approved: ${points} points added` : `${kindNames[entry.kind]} record approved`)
        : `${kindNames[entry.kind]} record sent back: ${input.note}`]);
  });
}

export type Entry = { id: string; kind: Kind; category: string; title: string; organisation: string | null; guide: string | null;
  started_on: string; ended_on: string | null; hours: number | null; points_claimed: number | null; points_awarded: number | null;
  details: string | null; proof_filename: string | null; state: string; decision_note: string | null; decided_by: string | null; created_at: Date };
const entryColumns = `e.id,e.kind,e.category,e.title,e.organisation,e.guide,to_char(e.started_on,'YYYY-MM-DD') AS started_on,
  to_char(e.ended_on,'YYYY-MM-DD') AS ended_on,e.hours,e.points_claimed,e.points_awarded,e.details,e.proof_filename,e.state,e.decision_note,
  (SELECT d.name FROM "user" d WHERE d.id=e.decided_by) AS decided_by,e.created_at`;
const kindsOf = (group: "activity" | "internship"): Kind[] => group === "activity" ? ["activity"] : ["internship", "mini_project", "project"];

/** A student's own entries of one group, newest first, and their points target. */
export async function myRecords(scope: Scope, group: "activity" | "internship") {
  if (scope.role !== "student") return null;
  const [entries, target] = await Promise.all([
    db.query<Entry>(`SELECT ${entryColumns} FROM student_record_entry e WHERE e.institution_id=$1 AND e.student_id=$2 AND e.kind=ANY($3)
      AND e.state<>'withdrawn' ORDER BY e.started_on DESC,e.created_at DESC`, [scope.institution, scope.account, kindsOf(group)]),
    db.query<{ target: number }>("SELECT target FROM student_points_target WHERE institution_id=$1 AND student_id=$2", [scope.institution, scope.account]),
  ]);
  return { entries: entries.rows, target: target.rows[0]?.target ?? 100, targetSet: !!target.rows[0] };
}

export async function setPointsTarget(scope: Scope, raw: unknown) {
  const target = z.coerce.number().pipe(z.union([z.literal(100), z.literal(75), z.literal(50)])).parse(raw);
  if (!(await isStudent(scope))) throw unavailable();
  await db.query(`INSERT INTO student_points_target (institution_id,student_id,target) VALUES ($1,$2,$3)
    ON CONFLICT (institution_id,student_id) DO UPDATE SET target=EXCLUDED.target,set_at=clock_timestamp()`, [scope.institution, scope.account, target]);
}

export type Waiting = Entry & { student: string; student_name: string; section: string | null };
/** Entries waiting for this person's check, oldest first, and recent decisions. */
export async function reviewQueue(scope: Scope, group: "activity" | "internship") {
  if (!["faculty", "hod", "admin", "principal"].includes(scope.role)) return null;
  return (await db.query<Waiting>(`SELECT ${entryColumns},e.student_id AS student,${studentName("e.institution_id", "e.student_id")} AS student_name,
      (SELECT string_agg(DISTINCT sec.name,', ') FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
        WHERE r.institution_id=e.institution_id AND r.account_id=e.student_id AND r.role='student' AND r.ended_at IS NULL) AS section
    FROM student_record_entry e JOIN "user" u ON u.id=e.student_id
    WHERE e.institution_id=$1 AND e.kind=ANY($4) AND e.state IN ('submitted','approved','returned') AND ${checks("e.student_id")}
      AND (e.state='submitted' OR e.decided_at > clock_timestamp() - interval '30 days')
    ORDER BY e.state<>'submitted',e.created_at LIMIT 300`, [scope.institution, scope.account, scope.role, kindsOf(group)])).rows;
}

export type StudentPoints = { student: string; name: string; section: string | null; awarded: number; waiting: number; target: number;
  internships: number; projects: number };
/** Every student this person may check, with approved points, entries waiting, target and approved internships and projects. */
export async function pointsOverview(scope: Scope): Promise<StudentPoints[]> {
  if (!["faculty", "hod", "admin", "principal"].includes(scope.role)) return [];
  return (await db.query<StudentPoints>(`SELECT st.account_id AS student,${studentName("$1", "st.account_id")} AS name,
      (SELECT string_agg(DISTINCT sec.name,', ') FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
        WHERE r.institution_id=$1 AND r.account_id=st.account_id AND r.role='student' AND r.ended_at IS NULL) AS section,
      coalesce((SELECT sum(points_awarded)::int FROM student_record_entry e WHERE e.institution_id=$1 AND e.student_id=st.account_id AND e.kind='activity' AND e.state='approved'),0) AS awarded,
      (SELECT count(*)::int FROM student_record_entry e WHERE e.institution_id=$1 AND e.student_id=st.account_id AND e.state='submitted') AS waiting,
      coalesce((SELECT target FROM student_points_target t WHERE t.institution_id=$1 AND t.student_id=st.account_id),100) AS target,
      (SELECT count(*)::int FROM student_record_entry e WHERE e.institution_id=$1 AND e.student_id=st.account_id AND e.kind='internship' AND e.state='approved') AS internships,
      (SELECT count(*)::int FROM student_record_entry e WHERE e.institution_id=$1 AND e.student_id=st.account_id AND e.kind IN ('mini_project','project') AND e.state='approved') AS projects
    FROM (SELECT DISTINCT m.account_id FROM membership m JOIN roster r ON (r.institution_id,r.account_id,r.role)=(m.institution_id,m.account_id,'student') AND r.ended_at IS NULL
      WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL) st
    JOIN "user" u ON u.id=st.account_id
    WHERE ${checks("st.account_id")}
    ORDER BY section,name LIMIT 2000`, [scope.institution, scope.account, scope.role])).rows;
}

/** The proof file, for the student who added it or anyone who may check it. */
export async function entryProof(scope: Scope, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  return (await db.query<{ filename: string; mime: string; bytes: Buffer; from: string }>(`SELECT e.proof_filename AS filename,e.proof_mime AS mime,e.proof_bytes AS bytes,e.student_id AS "from"
    FROM student_record_entry e WHERE e.institution_id=$1 AND e.id=$4 AND e.proof_bytes IS NOT NULL
      AND ((e.student_id=$2 AND $3='student') OR ${checks("e.student_id")})`, [scope.institution, scope.account, scope.role, id])).rows[0] ?? null;
}
