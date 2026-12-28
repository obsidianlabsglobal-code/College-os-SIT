import type { PoolClient } from "pg";
import { cache } from "react";
import { db, transaction } from "./db";
import { saveFile, type Upload } from "./files";
import type { Scope } from "./scope";
import { tellDeciders } from "./waiting";
import { phaseOrder, semesterJoin, subjectClosed, type SemesterPhase } from "./semester-dates";
import { stale, WorkflowError } from "./workflow-error";
import { studentName } from "./student-name";
import { fileMarks, once } from "./send-once";

export { WorkflowError };

// The course's department must be switched on (db/036): when the office switches a department off, its assignments,
// submissions and attachments close to everyone on its rosters (security review, 28 Nov).
const departmentOn = (offering: string) => `EXISTS (SELECT 1 FROM offering dof JOIN course dc ON (dc.institution_id,dc.id)=(dof.institution_id,dof.course_id)
 JOIN department dd ON (dd.institution_id,dd.id)=(dc.institution_id,dc.department_id) AND dd.active
 WHERE dof.institution_id=$1 AND dof.id=${offering})`;
const activeRoster = `EXISTS (
 SELECT 1 FROM roster r JOIN membership m
 ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role=r.role
 WHERE r.institution_id=a.institution_id AND r.offering_id=a.offering_id
 AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL) AND ${departmentOn("a.offering_id")}`;

/** The same rule as `activeRoster`, worked out once as a list and not again for every row. */
const ownOfferings = `ARRAY(SELECT r.offering_id FROM roster r JOIN membership m USING (institution_id,account_id,role)
  WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL AND ${departmentOn("r.offering_id")})`;

/** A draft is private to its author until published; drafts from before authors were recorded (no author) stay shared. */
export const visibleToTeacher = (a: string, account: string) => `(${a}.published_at IS NOT NULL OR ${a}.author_id IS NULL OR ${a}.author_id=${account})`;

async function requireRoster(client: PoolClient, scope: Scope, offering: string, role: "student" | "faculty") {
  if (scope.role !== role) throw stale();
  const result = await client.query(
    `SELECT 1 FROM membership m JOIN roster r USING (institution_id,account_id,role)
     WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND r.offering_id=$4
     AND m.ended_at IS NULL AND r.ended_at IS NULL AND ${departmentOn("$4")} FOR SHARE OF m,r`,
    [scope.institution, scope.account, role, offering],
  );
  if (!result.rowCount) throw stale();
}

export async function audit(client: PoolClient, scope: Scope, entity: string, action: string, revision?: number, subject?: string) {
  const { rows: [event] } = await client.query<{ id: string }>(
    "INSERT INTO audit_event (institution_id,actor_id,entity_id,action,revision,subject_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [scope.institution, scope.account, entity, action, revision, subject],
  );
  await tellDeciders(client, scope.institution, scope.account, entity, action, event?.id);
}

type Assignment = { id: string; offering_id: string; author_id: string | null; title: string; description: string; deadline: Date; max_marks: number; rubric: string | null; published_at: Date | null; accepting: boolean; course: string; section: string; timezone: string };

export async function assignments(scope: Scope, id?: string, offering?: string) {
  if (scope.role !== "student" && scope.role !== "faculty") return [];
  const { rows } = await db.query<Assignment>(
    `SELECT a.*,a.deadline >= clock_timestamp() AS accepting,c.name AS course,s.name AS section,i.timezone FROM assignment a
     JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
     JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
     JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
     JOIN institution i ON i.id=a.institution_id
     WHERE a.institution_id=$1 AND ${activeRoster} AND (($3='faculty' AND ${visibleToTeacher("a", "$2")}) OR a.published_at IS NOT NULL)
     AND ($4::uuid IS NULL OR a.id=$4) AND ($5::uuid IS NULL OR a.offering_id=$5) ORDER BY a.deadline,a.id`,
    [scope.institution, scope.account, scope.role, id ?? null, offering ?? null],
  );
  return rows;
}

export async function pendingStudentAssignments(scope:Scope,limit:number) {
  if (scope.role!=="student") return [];
  if (!Number.isInteger(limit) || limit<1 || limit>100) throw new WorkflowError("Invalid result limit.");
  return (await db.query<{id:string;title:string;course:string;deadline:Date;timezone:string}>(`
    SELECT a.id,a.title,c.name AS course,a.deadline,i.timezone FROM assignment a
    JOIN institution i ON i.id=a.institution_id
    JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE a.institution_id=$1 AND ${activeRoster} AND a.published_at IS NOT NULL AND a.deadline>=now()
      AND NOT EXISTS (SELECT 1 FROM submission s WHERE
        (s.institution_id,s.assignment_id,s.student_id)=(a.institution_id,a.id,$2))
    ORDER BY a.deadline,a.id LIMIT $4`,[scope.institution,scope.account,scope.role,limit])).rows;
}

export async function studentAssignmentSummaries(scope: Scope) {
  if (scope.role !== "student") return [];
  const { rows } = await db.query<{
    id: string; title: string; course: string; section: string; deadline: Date; accepting: boolean;
    submitted: boolean; result_published_at: Date | null; offering_id: string; timezone: string;
    /** Its deadline had passed when the student's request to join this class was approved: it was never theirs to hand in. */ before_joining: boolean;
  }>(
    `SELECT a.id,a.title,c.name AS course,sec.name AS section,a.deadline,a.offering_id,i.timezone,
       a.deadline >= clock_timestamp() AS accepting,s.id IS NOT NULL AS submitted,
       s.id IS NULL AND coalesce(a.deadline < (SELECT min(q.decided_at) FROM signup_request q WHERE q.institution_id=$1 AND q.account_id=$2 AND q.section_id=o.section_id
         AND q.state='approved'),false) AS before_joining,
       (SELECT max(g.published_at) FROM grade g
        WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id)) AS result_published_at
     FROM assignment a
     JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
     JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
     JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
     JOIN institution i ON i.id=a.institution_id
     LEFT JOIN submission s ON (s.institution_id,s.assignment_id,s.student_id)=(a.institution_id,a.id,$2)
     WHERE a.institution_id=$1 AND a.offering_id=ANY(${ownOfferings}) AND a.published_at IS NOT NULL
     ORDER BY a.deadline,a.id`, [scope.institution,scope.account,scope.role],
  );
  return rows;
}

/** The person's own subjects. cache(): several parts of one page ask for them. */
export const offerings = cache(async function offerings(scope: Scope, id?: string) {
  if (scope.role !== "faculty" && scope.role !== "student") return [];
  return (await db.query<{ id: string; label: string; course: string; course_id: string; section: string; term: string; scheme: string; timezone: string; retired: boolean; phase: SemesterPhase; first_day: string | null }>(
    `SELECT a.id,c.name || ' · ' || s.name || ' · ' || t.name AS label,c.name AS course,a.course_id,s.name AS section,t.name AS term,sc.name AS scheme,i.timezone,
       ${subjectClosed("a")} AS retired,w.phase,to_char(w.first_day,'YYYY-MM-DD') AS first_day
     FROM (SELECT id AS offering_id,id,institution_id,course_id,section_id,term_id,retired_at FROM offering WHERE institution_id=$1) a
     JOIN course c ON (c.institution_id,c.id)=(a.institution_id,a.course_id)
     JOIN section s ON (s.institution_id,s.id)=(a.institution_id,a.section_id)
     JOIN academic_term t ON (t.institution_id,t.id)=(a.institution_id,a.term_id)
     JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(t.institution_id,t.scheme_id)
     JOIN institution i ON i.id=a.institution_id ${semesterJoin("a")}
     WHERE a.institution_id=$1 AND a.id=ANY(${ownOfferings}) AND ($4::uuid IS NULL OR a.id=$4) ORDER BY ${phaseOrder("w.phase")},label,a.id`,
    [scope.institution, scope.account, scope.role,id ?? null],
  )).rows;
});

export function createAssignment(scope: Scope, input: { offering: string; title: string; description: string; deadline: string; marks: number; rubric?: string; file: Upload | null;
  outcomes?: string[]; concepts?: { id: string; marks: number }[] }, key?: string) {
  return transaction(client => once(client, scope, "assignment-create", key, [{ ...input, file: null }, fileMarks(input.file ? [input.file] : [])], async () => {
    await requireRoster(client, scope, input.offering, "faculty");
    const { rows: [created] } = await client.query<{ id: string }>(
      `INSERT INTO assignment (institution_id,offering_id,title,description,deadline,max_marks,rubric,author_id)
       SELECT id,$2,$3,$4,$5::timestamp AT TIME ZONE timezone,$6,$7,$8 FROM institution
       WHERE id=$1 AND $5::timestamp AT TIME ZONE timezone > clock_timestamp() RETURNING id`,
      [scope.institution, input.offering, input.title, input.description, input.deadline, input.marks, input.rubric, scope.account],
    );
    if (!created) throw new WorkflowError("Choose a deadline in the future.");
    if (input.file) await saveFile(client, scope.institution, { assignment: created.id }, input.file);
    // FC-008: tag the draft with approved outcomes of this offering's course, in the same transaction.
    if (input.outcomes?.length) await client.query(`INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by)
      SELECT k.institution_id,$2,k.id,$4 FROM course_outcome k JOIN offering o ON o.institution_id=k.institution_id AND o.course_id=k.course_id
      WHERE k.institution_id=$1 AND o.id=$3 AND k.state='approved' AND k.id=ANY($5::uuid[])`,
    [scope.institution, created.id, input.offering, scope.account, input.outcomes]);
    // FC-008: record the marks the draft gives every approved concept of the course, in the same transaction. The list must be the
    // course's approved concepts as they stand now, so a concept approved or retired meanwhile stops the draft rather than skewing it.
    if (input.concepts) {
      const { rows } = await client.query<{ id: string }>(`SELECT k.id FROM course_concept k
        JOIN course_outcome co ON (co.institution_id,co.id)=(k.institution_id,k.course_outcome_id) AND co.state='approved'
        JOIN offering o ON o.institution_id=co.institution_id AND o.course_id=co.course_id
        WHERE k.institution_id=$1 AND o.id=$2 AND k.state='approved' FOR SHARE OF k`, [scope.institution, input.offering]);
      const live = new Set(rows.map(r => r.id));
      if (live.size !== input.concepts.length || input.concepts.some(k => !live.has(k.id) || !Number.isInteger(k.marks) || k.marks < 0))
        throw new WorkflowError("This course’s approved concepts changed while the draft was being built. Try again.");
      if (live.size) await client.query(`INSERT INTO assessment_concept (institution_id,assignment_id,concept_id,marks,recorded_by)
        SELECT $1,$2,x.id,x.marks,$3 FROM unnest($4::uuid[],$5::int[]) AS x(id,marks)`,
      [scope.institution, created.id, scope.account, input.concepts.map(k => k.id), input.concepts.map(k => k.marks)]);
    }
    await audit(client, scope, created.id, "assignment.created");
    return created.id;
  }));
}

async function lockAssignment(client: PoolClient, scope: Scope, id: string, role: "student" | "faculty", lock: "SHARE" | "UPDATE") {
  const { rows: [assignment] } = await client.query<Assignment>(
    `SELECT * FROM assignment WHERE institution_id=$1 AND id=$2 FOR ${lock}`, [scope.institution, id],
  );
  if (!assignment) throw stale();
  await requireRoster(client, scope, assignment.offering_id, role);
  // Another teacher's unpublished draft is not theirs to publish, grade or change.
  if (!assignment.published_at && assignment.author_id && assignment.author_id !== scope.account) throw stale();
  return assignment;
}

export function publishAssignment(scope: Scope, id: string) {
  return transaction(async client => {
    const assignment = await lockAssignment(client, scope, id, "faculty", "UPDATE");
    if (assignment.published_at) return;
    const updated = await client.query(
      "UPDATE assignment SET published_at=clock_timestamp() WHERE institution_id=$1 AND id=$2 AND deadline > clock_timestamp()",
      [scope.institution, id],
    );
    if (!updated.rowCount) throw new WorkflowError("The deadline has passed.");
    await audit(client, scope, id, "assignment.published");
  });
}

export async function submitAssignment(scope: Scope, id: string, request: string, body: string, file: Upload | null) {
  if (!body && !file) throw new WorkflowError("Enter a response or attach a file.");
  return transaction(async client => {
    const assignment = await lockAssignment(client, scope, id, "student", "SHARE");
    if (!assignment.published_at) throw stale();
    const values = [scope.institution, id, scope.account, request, body || null];
    const result = await client.query<{ id: string }>(
      `WITH received AS (SELECT clock_timestamp() AS at)
       INSERT INTO submission (institution_id,assignment_id,student_id,request_id,body,submitted_at)
       SELECT $1,$2,$3,$4,$5,at FROM received WHERE at <= $6
       ON CONFLICT (institution_id,assignment_id,student_id) DO NOTHING RETURNING id`, [...values, assignment.deadline],
    );
    const created = result.rows[0];
    if (!created) {
      const { rows: [existing] } = await client.query<{ id: string; request_id: string }>(
        "SELECT id,request_id FROM submission WHERE institution_id=$1 AND assignment_id=$2 AND student_id=$3", values.slice(0, 3),
      );
      if (existing?.request_id === request) return existing.id;
      throw new WorkflowError(existing ? "You already submitted this assignment." : "The deadline has passed.");
    }
    if (file) await saveFile(client, scope.institution, { submission: created.id }, file);
    await audit(client, scope, created.id, "submission.received");
    return created.id;
  });
}

type Grade = { revision: number; marks: number; feedback: string; reason: string | null; published_at: Date | null };
type Submission = { id: string; name: string; body: string | null; submitted_at: Date; draft: Grade | null; published: Grade | null };

export async function submissionPreview(scope: Scope, assignment: string, limit: number) {
  if (scope.role !== "faculty") return [];
  return (await db.query<{ id: string; name: string; draft: boolean; published: boolean }>(
    `SELECT s.id,${studentName("$1", "u.id", "u.name")} AS name,
      EXISTS (SELECT 1 FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id)
        AND g.published_at IS NULL AND g.superseded_at IS NULL) AS draft,
      EXISTS (SELECT 1 FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id)
        AND g.published_at IS NOT NULL) AS published
     FROM submission s JOIN "user" u ON u.id=s.student_id
     JOIN assignment a ON (a.institution_id,a.id)=(s.institution_id,s.assignment_id)
     WHERE a.institution_id=$1 AND a.id=$4 AND ${activeRoster}
     ORDER BY s.submitted_at,s.id LIMIT $5`,
    [scope.institution, scope.account, scope.role, assignment, limit],
  )).rows;
}

export async function submissions(scope: Scope, assignment: string, only?: string | readonly string[]) {
  if (scope.role !== "student" && scope.role !== "faculty") return [];
  return (await db.query<Submission>(
    `SELECT s.id,${studentName("$1", "u.id", "u.name")} AS name,s.body,s.submitted_at,
       CASE WHEN $3='faculty' THEN (SELECT to_jsonb(g) FROM grade g WHERE
         (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NULL AND g.superseded_at IS NULL) END AS draft,
       (SELECT to_jsonb(g) FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id)
         AND g.published_at IS NOT NULL ORDER BY g.revision DESC LIMIT 1) AS published
     FROM submission s JOIN "user" u ON u.id=s.student_id
     JOIN assignment a ON (a.institution_id,a.id)=(s.institution_id,s.assignment_id)
     WHERE a.institution_id=$1 AND a.id=$4 AND ${activeRoster}
       AND ($3='faculty' OR (s.student_id=$2 AND a.published_at IS NOT NULL))
       AND ($5::uuid[] IS NULL OR s.id=ANY($5))
     ORDER BY s.submitted_at,s.id`, [scope.institution, scope.account, scope.role, assignment, typeof only === "string" ? [only] : only ?? null],
  )).rows;
}

export type GradeInput = { assignment: string; submission: string; expected: number; expectedDraft: boolean; marks?: number; feedback?: string; reason?: string; publish: boolean };
export function updateGrade(scope: Scope, input: GradeInput) {
  return transaction(client => gradeIn(client, scope, input));
}

/** The grade write inside an open transaction, so rubric scores can join the same revision (lib/rubrics.ts). */
export async function gradeIn(client: PoolClient, scope: Scope, input: GradeInput) {
  {
    const assignment = await lockAssignment(client, scope, input.assignment, "faculty", "SHARE");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`grade:${scope.institution}:${input.submission}`]);
    const submission = await client.query(
      "SELECT id FROM submission WHERE institution_id=$1 AND id=$2 AND assignment_id=$3",
      [scope.institution, input.submission, input.assignment],
    );
    if (!submission.rowCount) throw stale();
    const key = [scope.institution, input.submission];
    const { rows: [latest] } = await client.query<Grade>(
      "SELECT * FROM grade WHERE institution_id=$1 AND submission_id=$2 ORDER BY revision DESC LIMIT 1", key,
    );
    const isDraft = Boolean(latest && !latest.published_at);
    if ((latest?.revision ?? 0) !== input.expected || isDraft !== input.expectedDraft) {
      if (input.publish && latest?.revision === input.expected && latest.published_at) return;
      throw new WorkflowError("This grade changed. Refresh and try again.");
    }
    if (input.publish) {
      if (!latest) throw new WorkflowError("Save a draft before publishing.");
      if (latest.published_at) return;
      await client.query(
        "UPDATE grade SET published_at=clock_timestamp() WHERE institution_id=$1 AND submission_id=$2 AND revision=$3",
        [...key, latest.revision],
      );
      await audit(client, scope, input.submission, "grade.published", latest.revision);
      return;
    }
    if (input.marks === undefined || input.marks < 0 || input.marks > assignment.max_marks || !input.feedback?.trim()) {
      throw new WorkflowError("Enter valid marks and feedback.");
    }
    const revision = input.expected + 1;
    if ((latest?.published_at || latest?.reason) && !input.reason?.trim()) {
      throw new WorkflowError("Enter a reason for this correction.");
    }
    if (latest && !latest.published_at) {
      await client.query("UPDATE grade SET superseded_at=clock_timestamp() WHERE institution_id=$1 AND submission_id=$2 AND revision=$3", [...key, latest.revision]);
    }
    await client.query(
      "INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,reason) VALUES ($1,$2,$3,$4,$5,$6)",
      [...key, revision, input.marks, input.feedback, latest?.published_at || latest?.reason ? input.reason?.trim() : null],
    );
    await audit(client, scope, input.submission, latest?.published_at || latest?.reason ? "grade.correction_drafted" : "grade.drafted", revision);
    return revision;
  }
}

export async function files(scope: Scope, assignment: string, id?: string, submissionIds?: readonly string[]) {
  if (scope.role !== "student" && scope.role !== "faculty") return [];
  return (await db.query<{ id: string; submission_id: string | null; filename: string; mime: string; bytes: Buffer | null }>(
    `SELECT f.id,f.submission_id,f.filename,f.mime,CASE WHEN $5::uuid IS NOT NULL THEN f.bytes END AS bytes
     FROM attachment f LEFT JOIN submission s ON (s.institution_id,s.id)=(f.institution_id,f.submission_id)
     JOIN assignment a ON a.institution_id=f.institution_id AND a.id=COALESCE(f.assignment_id,s.assignment_id)
     WHERE a.institution_id=$1 AND a.id=$4 AND ${activeRoster}
     AND (($3='faculty' AND ${visibleToTeacher("a", "$2")}) OR (a.published_at IS NOT NULL AND (s.id IS NULL OR s.student_id=$2)))
     AND ($5::uuid IS NULL OR f.id=$5)
     AND ($6::uuid[] IS NULL OR f.assignment_id=a.id OR f.submission_id=ANY($6))`,
    [scope.institution, scope.account, scope.role, assignment, id ?? null, submissionIds ?? null],
  )).rows;
}

export type AssessmentRecord = { id: string; title: string; course: string; term: string; scheme: string; deadline: Date; max_marks: number; submitted_at: Date | null;
  marks: number | null; published_at: Date | null; corrected: boolean };

/** SA-017: the student's chronological cross-course record. Only published results appear; drafts stay private to faculty. */
export async function assessmentHistory(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<AssessmentRecord>(
    `SELECT a.id,a.title,c.name AS course,t.name AS term,sc.name AS scheme,a.deadline,a.max_marks,s.submitted_at,p.marks,p.published_at,coalesce(p.revision>1,false) AS corrected
     FROM assignment a
     JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
     JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
     JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
     JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(t.institution_id,t.scheme_id)
     LEFT JOIN submission s ON (s.institution_id,s.assignment_id,s.student_id)=(a.institution_id,a.id,$2)
     LEFT JOIN LATERAL (SELECT g.marks,g.published_at,g.revision FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id)
       AND g.published_at IS NOT NULL ORDER BY g.revision DESC LIMIT 1) p ON true
     WHERE a.institution_id=$1 AND ${activeRoster} AND a.published_at IS NOT NULL AND (s.id IS NOT NULL OR a.deadline < clock_timestamp())
     ORDER BY coalesce(s.submitted_at,a.deadline) DESC,a.id`, [scope.institution, scope.account, scope.role])).rows;
}
