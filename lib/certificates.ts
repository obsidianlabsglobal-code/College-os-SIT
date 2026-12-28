import { randomBytes } from "node:crypto";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { attendancePercentage } from "./attendance-math";
import { moveRequest, takeLetterRequest, takeOverRequest } from "./connected";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { semesterJoin, type SemesterPhase } from "./semester-dates";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// AD-011 / AD-012: certificates drafted from current records (with the source records listed), issued by an
// administrator with a verification code, and revocable with a reason. Students see only issued certificates.
const unavailable = stale;
export type CertificateKind = "bonafide" | "attendance" | "results";
export const kindLabel: Record<CertificateKind, string> = { bonafide: "Bonafide (enrollment)", attendance: "Attendance", results: "Published results" };
const admin = `EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)`;

/** SQL: the holder's name exactly as certificate `k` has it in its text, so the page, public verification and the office's check can
 * never disagree with the paper, whatever is corrected later (a corrected name needs a new certificate). Text not written by `compose` falls
 * back to the name on the college's records when it was drafted. */
export const holderName = `coalesce(substring(k.body from 'This is to certify that (.+?) (?:is a current student enrolled in:|has the following recorded attendance|has these published results:)'),
  (SELECT n.new_name FROM name_correction n WHERE (n.institution_id,n.account_id)=(k.institution_id,k.student_id)
  AND n.state='approved' AND n.decided_at<=k.drafted_at ORDER BY n.decided_at DESC LIMIT 1),u.name)`;

async function compose(institution: string, student: string, kind: CertificateKind) {
  const { rows: [who] } = await db.query<{ name: string; institution: string; today: string }>(`SELECT ${studentName("$1", "u.id")} AS name,i.name AS institution,
      to_char(clock_timestamp() AT TIME ZONE i.timezone,'DD Mon YYYY') AS today FROM "user" u, institution i WHERE u.id=$2 AND i.id=$1`, [institution, student]);
  const { rows: offerings } = await db.query<{ id: string; label: string; phase: SemesterPhase }>(`SELECT o.id,c.name||' · '||s.name||' · '||t.name||' · '||sc.name AS label,w.phase
    FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id) JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(t.institution_id,t.scheme_id) ${semesterJoin("o")}
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL ORDER BY label`, [institution, student]);
  if (!offerings.length) throw new WorkflowError("This student has no current enrollment to certify.");
  // After a class moved semester, the older class lists stay open for exams: a student is enrolled in the semester that runs now. Someone
  // without a class in it is certified with the lists they have. Attendance leaves out a semester that has not started.
  const running = offerings.filter(o => o.phase === "current"), enrolled = running.length ? running : offerings;
  const header = `${who.institution}\n${kindLabel[kind]} certificate · ${who.today}\n\nThis is to certify that ${who.name}`;
  if (kind === "bonafide") return { body: `${header} is a current student enrolled in:\n${enrolled.map(o => `• ${o.label}`).join("\n")}`,
    sources: enrolled.map(o => `offering:${o.id}`) };
  if (kind === "attendance") {
    const { rows } = await db.query<{ offering: string; present: number; marked: number; sessions: string[] }>(`SELECT cs.offering_id AS offering,
        count(*) FILTER (WHERE m.status='present')::int AS present,count(*)::int AS marked,array_agg(cs.id::text||' r'||m.revision) AS sessions
      FROM class_session cs JOIN class_attendance_mark m ON (m.institution_id,m.session_id)=(cs.institution_id,cs.id) AND m.student_id=$2
      WHERE cs.institution_id=$1 AND cs.offering_id=ANY($3) AND cs.state='conducted'
        AND m.revision=(SELECT max(revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(cs.institution_id,cs.id))
      GROUP BY cs.offering_id`, [institution, student, offerings.map(o => o.id)]);
    return { body: `${header} has the following recorded attendance (each class's latest record):\n${offerings.filter(o => o.phase !== "next").map(o => {
        const r = rows.find(x => x.offering === o.id);
        return `• ${o.label}: ${r ? `${r.present} of ${r.marked} classes (${attendancePercentage(r.present, r.marked)}%)` : "no recorded classes"}`; }).join("\n")}`,
      sources: rows.flatMap(r => r.sessions.map(x => `class_session:${x}`)) };
  }
  const { rows } = await db.query<{ id: string; title: string; course: string; marks: number; max_marks: number; revision: number }>(`SELECT DISTINCT ON (s.id) a.id,a.title,c.name AS course,
      g.marks,a.max_marks,g.revision FROM submission s JOIN assignment a ON (a.institution_id,a.id)=(s.institution_id,s.assignment_id)
    JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN grade g ON (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NOT NULL
    WHERE s.institution_id=$1 AND s.student_id=$2 AND a.offering_id=ANY($3) ORDER BY s.id,g.revision DESC`, [institution, student, offerings.map(o => o.id)]);
  return { body: `${header} has these published results:\n${rows.length ? rows.map(r => `• ${r.course} · ${r.title}: ${r.marks}/${r.max_marks}`).join("\n") : "• none published yet"}`,
    sources: rows.map(r => `assignment:${r.id} grade r${r.revision}`) };
}

export type Certificate = { id: string; student: string; student_id: string; kind: CertificateKind; body: string; sources: string[]; state: "draft" | "issued" | "revoked";
  drafted_at: Date; issued_at: Date | null; verification_code: string | null; revoke_reason: string | null; request_id: string | null;
  /** For a draft prepared from a request: whether that request is still open, so the draft can still be issued. */
  request_open: boolean | null };
export async function certificates(scope: Scope) {
  const where = scope.role === "admin" ? admin : scope.role === "student"
    ? `k.student_id=$2 AND k.state<>'draft' AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL)` : null;
  if (!where) return [];
  return (await db.query<Certificate>(`SELECT k.id,${holderName} AS student,k.student_id,k.kind,k.body,k.sources,k.state,k.drafted_at,k.issued_at,k.verification_code,k.revoke_reason,k.request_id,
      (SELECT q.status IN ('submitted','in_progress') FROM service_request q WHERE q.institution_id=k.institution_id AND q.id=k.request_id) AS request_open
    FROM certificate k JOIN "user" u ON u.id=k.student_id WHERE k.institution_id=$1 AND ${where} ORDER BY k.drafted_at DESC LIMIT 100`,
  [scope.institution, scope.account])).rows;
}

export async function certificateStudents(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,${studentName("$1", "u.id")} AS name FROM membership m JOIN "user" u ON u.id=m.account_id
    WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL AND ${admin} ORDER BY name`, [scope.institution, scope.account])).rows;
}

const draftInput = z.object({ student: z.string().min(1).max(100), kind: z.enum(["bonafide", "attendance", "results"]) });
export async function draftCertificate(scope: Scope, raw: unknown) {
  return prepare(scope, draftInput.parse(raw));
}

/** A bonafide (enrollment) certificate prepared for the student who asked, from that student's open enrollment-letter request.
 * The draft carries the request; issuing it resolves the request. One request gives at most one certificate. */
export async function draftCertificateFromRequest(scope: Scope, request: unknown) {
  const id = z.uuid().parse(request);
  if (scope.role !== "admin") throw onlyFor("admin");
  const { rows: [row] } = await db.query<{ student_id: string }>("SELECT student_id FROM service_request WHERE institution_id=$1 AND id=$2", [scope.institution, id]);
  if (!row) throw new WorkflowError("This request is unavailable.");
  return prepare(scope, { student: row.student_id, kind: "bonafide" }, id);
}

async function prepare(scope: Scope, input: z.infer<typeof draftInput>, request?: string) {
  if (scope.role !== "admin") throw onlyFor("admin");
  const { rows: [ok] } = await db.query<{ admin: boolean; student: boolean }>(`SELECT ${admin} AS admin,
    EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$3 AND role='student' AND ended_at IS NULL) AS student`,
  [scope.institution, scope.account, input.student]);
  if (!ok.admin) throw unavailable();
  if (!ok.student) throw new WorkflowError("Choose a current student.");
  const { body, sources } = await compose(scope.institution, input.student, input.kind);
  try {
    return await transaction(async client => {
      // Under the request's lock: still open, handled by this staff member, and asked by this same student.
      if (request && await takeLetterRequest(client, scope, request) !== input.student) throw new WorkflowError("This request is unavailable.");
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO certificate (institution_id,student_id,kind,body,sources,drafted_by,request_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.student, input.kind, body, JSON.stringify(sources), scope.account, request ?? null]);
      await audit(client, scope, row.id, "certificate.drafted", undefined, input.student);
      return row.id;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new WorkflowError("A certificate has already been prepared for this request.");
    throw error;
  }
}

/** The text a draft certificate would hold, built from current records, without saving anything (AURA document preparation).
 * Same checks as `draftCertificate`: the caller holds a current office post and the student is current. */
export async function certificatePreview(scope: Scope, raw: unknown) {
  const input = draftInput.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  const { rows: [ok] } = await db.query<{ admin: boolean; student: boolean; name: string | null }>(`SELECT ${admin} AS admin,
    EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$3 AND role='student' AND ended_at IS NULL) AS student,
    (SELECT ${studentName("$1", "u.id")} FROM "user" u WHERE u.id=$3) AS name`, [scope.institution, scope.account, input.student]);
  if (!ok.admin) throw unavailable();
  if (!ok.student || !ok.name) throw new WorkflowError("Choose a current student.");
  const { body, sources } = await compose(scope.institution, input.student, input.kind);
  return { student: ok.name, kind: input.kind, body, records: sources.length };
}

/** Issues a draft with a verification code. Any current office member may issue, not only whoever prepared it. A certificate
 * prepared from a request resolves that request in the same transaction: the issuer takes the request over (an audited
 * assignment) and resolves it through the request's own state machine, so the request records who resolved it, and either
 * both happen or neither does. */
export function issueCertificate(scope: Scope, id: unknown) {
  const certificate = z.uuid().parse(id);
  if (scope.role !== "admin") throw onlyFor("admin");
  const code = randomBytes(6).toString("hex").toUpperCase();
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ kind: CertificateKind; request_id: string | null }>(`UPDATE certificate SET state='issued',issued_by=$2,issued_at=clock_timestamp(),verification_code=$4
      WHERE institution_id=$1 AND id=$3 AND state='draft' AND ${admin} RETURNING kind,request_id`, [scope.institution, scope.account, certificate, code]);
    if (!row) throw new WorkflowError("This certificate is not a draft.");
    await audit(client, scope, certificate, "certificate.issued");
    if (row.request_id) await takeOverRequest(client, scope, row.request_id);
    if (row.request_id) await moveRequest(client, scope, row.request_id, "resolved",
      `Your ${kindLabel[row.kind].toLowerCase()} certificate is ready. Open Certificates to see or print it. Verification code ${code}.`);
    return code;
  });
}

export function revokeCertificate(scope: Scope, raw: unknown) {
  const input = z.object({ certificate: z.uuid(), reason: z.string().trim().min(1).max(500) }).parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ request_id: string | null }>(`UPDATE certificate SET state='revoked',revoked_at=clock_timestamp(),revoke_reason=$4
      WHERE institution_id=$1 AND id=$3 AND state='issued' AND ${admin} RETURNING request_id`, [scope.institution, scope.account, input.certificate, input.reason]);
    if (!row) throw new WorkflowError("Only an issued certificate can be revoked.");
    await audit(client, scope, input.certificate, "certificate.revoked");
    // The request it answered stays resolved, but its outcome no longer says only that the certificate is ready.
    if (row.request_id) {
      await client.query(`UPDATE service_request SET outcome=coalesce(outcome||E'\\n','')||$3 WHERE institution_id=$1 AND id=$2`,
        [scope.institution, row.request_id, `Certificate revoked: ${input.reason}`]);
      await audit(client, scope, row.request_id, "service_request.certificate_revoked");
    }
  });
}

export type PrintableCertificate = { id: string; kind: CertificateKind; body: string; state: "issued" | "revoked"; student: string; student_id: string; institution: string;
  issued_on: string; verification_code: string; revoke_reason: string | null };
/** One issued (or revoked) certificate in full, for printing: only its own student (while a current student) and the office. */
export async function printableCertificate(scope: Scope, id: string) {
  if (!z.uuid().safeParse(id).success || (scope.role !== "admin" && scope.role !== "student")) return null;
  const reader = scope.role === "admin" ? admin
    : `k.student_id=$2 AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL)`;
  const { rows: [row] } = await db.query<PrintableCertificate>(`SELECT k.id,k.kind,k.body,k.state,${holderName} AS student,k.student_id,i.name AS institution,
      to_char(k.issued_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS issued_on,k.verification_code,k.revoke_reason
    FROM certificate k JOIN "user" u ON u.id=k.student_id JOIN institution i ON i.id=k.institution_id
    WHERE k.institution_id=$1 AND k.id=$3 AND k.state<>'draft' AND ${reader}`, [scope.institution, scope.account, id]);
  return row ?? null;
}

/** Public verification by code. Shows what a verifier needs and nothing more: type, institution, holder initials, status. */
export async function verifyCertificate(code: string) {
  if (!/^[0-9A-F]{12}$/.test(code)) return null;
  const { rows: [row] } = await db.query<{ kind: CertificateKind; institution: string; holder: string; issued_on: string; state: string }>(`SELECT k.kind,i.name AS institution,
      regexp_replace(${holderName},'(\\S)\\S*','\\1.','g') AS holder,to_char(k.issued_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS issued_on,k.state
    FROM certificate k JOIN institution i ON i.id=k.institution_id JOIN "user" u ON u.id=k.student_id WHERE k.verification_code=$1`, [code]);
  return row ?? null;
}
