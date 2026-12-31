import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { isBelow } from "./attendance-insights";
import { db, transaction } from "./db";
import { internalScore, isLow, menteeMarks } from "./internal-marks";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// Proctor diary (batch P, db/986). A mentor (mentor_assignment, FC-016) records dated meetings with each current mentee and
// a per-semester summary. Mentors see only their current mentees; the HOD reads the records of students currently on a
// roll in their department. Students do not read the diary. No parent phone numbers are taken or stored.
const unavailable = () => new WorkflowError("This record is unavailable.");
export const parentContacts = { none: "Parent not contacted", call: "Phone call", meeting: "Met in person", message: "Message" } as const;
export type ParentContact = keyof typeof parentContacts;

const activeMember = (account: string, role: string) =>
  `EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=a.institution_id AND x.account_id=${account} AND x.role='${role}' AND x.ended_at IS NULL)`;
// $1 institution, $2 viewer, $3 viewer role. The mentor's own current pairing, or a student on a current roll in the HOD's department.
const visible = `(($3='faculty' AND a.mentor_id=$2 AND a.ended_at IS NULL AND ${activeMember("$2", "faculty")} AND ${activeMember("a.student_id", "student")})
  OR ($3='hod' AND EXISTS (SELECT 1 FROM membership h JOIN course c ON (c.institution_id,c.department_id)=(h.institution_id,h.department_id)
    JOIN offering o ON (o.institution_id,o.course_id)=(c.institution_id,c.id) JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id)
    WHERE h.institution_id=a.institution_id AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL
      AND r.account_id=a.student_id AND r.role='student' AND r.ended_at IS NULL)))`;

export type ProctorMeeting = { id: string; met_on: string; topic: string; agreed_action: string; parent_contact: ParentContact;
  attendance_present: number; attendance_recorded: number; attendance_below: number; marks_courses: number; marks_low: number; recorded_at: string };
export type ProctorSummary = { semester: number; summary: string; revision: number; recorded_at: string };
export type ProctorRecord = { id: string; student_id: string; student: string; usn: string | null; semester: number | null; mentor: string;
  current: boolean; started_at: Date; ended_at: Date | null; meetings: ProctorMeeting[]; summaries: ProctorSummary[] };

const select = `SELECT a.id,a.student_id,${studentName("a.institution_id", "a.student_id", "su.name")} AS student,p.usn,p.semester,mu.name AS mentor,
    a.ended_at IS NULL AS current,a.started_at,a.ended_at,
    coalesce((SELECT json_agg(json_build_object('id',m.id,'met_on',to_char(m.met_on,'YYYY-MM-DD'),'topic',m.topic,'agreed_action',m.agreed_action,
      'parent_contact',m.parent_contact,'attendance_present',m.attendance_present,'attendance_recorded',m.attendance_recorded,
      'attendance_below',m.attendance_below,'marks_courses',m.marks_courses,'marks_low',m.marks_low,'recorded_at',m.recorded_at) ORDER BY m.met_on DESC,m.recorded_at DESC)
      FROM proctor_meeting m WHERE (m.institution_id,m.assignment_id)=(a.institution_id,a.id)),'[]') AS meetings,
    coalesce((SELECT json_agg(json_build_object('semester',s.semester,'summary',s.summary,'revision',s.revision,'recorded_at',s.recorded_at) ORDER BY s.semester DESC)
      FROM proctor_summary s WHERE (s.institution_id,s.assignment_id)=(a.institution_id,a.id)),'[]') AS summaries
  FROM mentor_assignment a JOIN "user" su ON su.id=a.student_id JOIN "user" mu ON mu.id=a.mentor_id
  LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(a.institution_id,a.student_id)
  WHERE a.institution_id=$1 AND ${visible}`;

/** Mentor: their current mentees' diaries. HOD: every pairing (current or ended) of students in their department. `student`: only this one's. */
export async function proctorRecords(scope: Scope, student: string | null = null): Promise<ProctorRecord[]> {
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  return (await db.query<ProctorRecord>(`${select} AND ($4::text IS NULL OR a.student_id=$4) ORDER BY student,a.started_at DESC LIMIT 500`, [scope.institution, scope.account, scope.role, student])).rows;
}

/** One pairing's record for printing, when the viewer may read it. */
export async function proctorRecord(scope: Scope, assignment: unknown): Promise<ProctorRecord | null> {
  const id = z.uuid().safeParse(assignment);
  if (!id.success || (scope.role !== "faculty" && scope.role !== "hod")) return null;
  return (await db.query<ProctorRecord>(`${select} AND a.id=$4`, [scope.institution, scope.account, scope.role, id.data])).rows[0] ?? null;
}

// Lock the mentor's faculty membership and their current pairing with a current student.
async function lockPairing(client: PoolClient, scope: Scope, assignment: string) {
  if (scope.role !== "faculty") throw unavailable();
  const { rowCount: member } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account]);
  if (!member) throw unavailable();
  const { rows: [pair] } = await client.query<{ student_id: string }>(`SELECT a.student_id FROM mentor_assignment a
    WHERE a.institution_id=$1 AND a.id=$3 AND a.mentor_id=$2 AND a.ended_at IS NULL AND ${activeMember("a.student_id", "student")} FOR SHARE`,
  [scope.institution, scope.account, assignment]);
  if (!pair) throw unavailable();
  return pair.student_id;
}

/**
 * The student's standing at this moment: present and recorded classes across their current subjects and how many subjects
 * are below their target (the same view Attendance uses), and on how many courses their published internal marks are low
 * (the same rule Marks uses).
 */
async function standingSnapshot(client: PoolClient, scope: Scope, student: string) {
  const { rows } = await client.query<{ present: number; recorded: number; target: number }>(`SELECT s.present,s.recorded,t.target FROM roster r
    JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,'student') AND m.ended_at IS NULL
    JOIN attendance_standing s ON (s.institution_id,s.offering_id,s.student_id)=(r.institution_id,r.offering_id,r.account_id)
    JOIN attendance_offering_target t ON (t.institution_id,t.offering_id)=(r.institution_id,r.offering_id)
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL`, [scope.institution, student]);
  const courses = (await menteeMarks(scope)).find(m => m.student_id === student)?.courses ?? [];
  const scored = courses.map(c => internalScore(c.items)).filter(s => s.counted > 0);
  return {
    present: rows.reduce((sum, r) => sum + r.present, 0), recorded: rows.reduce((sum, r) => sum + r.recorded, 0),
    below: rows.filter(r => isBelow(r.present, r.recorded, r.target)).length,
    marks_courses: scored.length, marks_low: scored.filter(s => isLow(s.scored, s.max)).length,
  };
}

const meetingInput = z.object({
  assignment: z.uuid(), met_on: z.iso.date(),
  topic: z.string().trim().min(1, "Say what you discussed.").max(300),
  agreed_action: z.string().trim().min(1, "Write down the action you agreed.").max(1000),
  parent_contact: z.enum(["none", "call", "meeting", "message"]),
});
/** A mentor records a meeting with a current mentee, with the student's attendance and marks as they stand now. */
export async function addProctorMeeting(scope: Scope, raw: unknown) {
  const input = meetingInput.parse(raw);
  return transaction(async client => {
    const student = await lockPairing(client, scope, input.assignment);
    const { rows: [day] } = await client.query<{ ok: boolean }>("SELECT $2::date <= (clock_timestamp() AT TIME ZONE timezone)::date AS ok FROM institution WHERE id=$1",
      [scope.institution, input.met_on]);
    if (!day?.ok) throw new WorkflowError("The meeting date cannot be in the future.");
    const snap = await standingSnapshot(client, scope, student);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO proctor_meeting (institution_id,assignment_id,met_on,topic,agreed_action,parent_contact,
        attendance_present,attendance_recorded,attendance_below,marks_courses,marks_low,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [scope.institution, input.assignment, input.met_on, input.topic, input.agreed_action,
      input.parent_contact, snap.present, snap.recorded, snap.below, snap.marks_courses, snap.marks_low, scope.account]);
    await audit(client, scope, row.id, "proctor.meeting_recorded");
    return row.id;
  });
}

const summaryInput = z.object({ assignment: z.uuid(), semester: z.coerce.number().int().min(1).max(10),
  summary: z.string().trim().min(1, "Write the semester summary.").max(2000) });
/** A mentor writes or revises the semester summary for a current mentee. */
export async function saveProctorSummary(scope: Scope, raw: unknown) {
  const input = summaryInput.parse(raw);
  return transaction(async client => {
    await lockPairing(client, scope, input.assignment);
    const { rows: [row] } = await client.query<{ revision: number }>(`INSERT INTO proctor_summary (institution_id,assignment_id,semester,summary,recorded_by)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (institution_id,assignment_id,semester) DO UPDATE
      SET summary=EXCLUDED.summary,revision=proctor_summary.revision+1,recorded_by=EXCLUDED.recorded_by,recorded_at=clock_timestamp()
      RETURNING revision`, [scope.institution, input.assignment, input.semester, input.summary, scope.account]);
    await audit(client, scope, input.assignment, "proctor.summary_saved", row.revision);
    return row.revision;
  });
}
