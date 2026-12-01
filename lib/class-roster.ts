import { db } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// FC-003: a teacher's class list for one course they teach, with each student's latest-record attendance there, and the
// course's session activity. Teachers on the course only; the roster and both memberships are re-checked on every read.
export type ClassMember = { id: string; name: string; usn: string | null; present: number; recorded: number; last_present: Date | null };
export type ClassActivity = { conducted: number; upcoming: number; unrecorded: number; cancelled: number };

const teaches = `EXISTS (SELECT 1 FROM roster t JOIN membership tm USING (institution_id,account_id,role)
  WHERE t.institution_id=$1 AND t.offering_id=$3 AND t.account_id=$2 AND t.role='faculty' AND t.ended_at IS NULL AND tm.ended_at IS NULL)`;

export async function classRoster(scope: Scope, offering: string): Promise<{ members: ClassMember[]; activity: ClassActivity; target: number | null } | null> {
  if (scope.role !== "faculty") return null;
  const args = [scope.institution, scope.account, offering];
  const [members, activity, target] = await Promise.all([
    db.query<ClassMember>(`SELECT u.id,${studentName("$1", "u.id")} AS name,p.usn,
        count(mk.*) FILTER (WHERE mk.status='present')::int AS present,count(mk.*)::int AS recorded,
        max(lower(s.slot)) FILTER (WHERE mk.status='present') AS last_present
      FROM roster r JOIN membership m USING (institution_id,account_id,role) JOIN "user" u ON u.id=r.account_id
      LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(r.institution_id,r.account_id)
      LEFT JOIN class_session s ON (s.institution_id,s.offering_id)=(r.institution_id,r.offering_id) AND s.state='conducted'
      LEFT JOIN class_attendance_mark mk ON (mk.institution_id,mk.session_id)=(s.institution_id,s.id) AND mk.student_id=r.account_id
        AND mk.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id))
      WHERE r.institution_id=$1 AND r.offering_id=$3 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL AND ${teaches}
      GROUP BY u.id,u.name,p.usn ORDER BY name`, args),
    db.query<ClassActivity>(`SELECT count(*) FILTER (WHERE s.state='conducted')::int AS conducted,
        count(*) FILTER (WHERE s.state='published' AND lower(s.slot) > now())::int AS upcoming,
        count(*) FILTER (WHERE s.state='published' AND upper(s.slot) <= now())::int AS unrecorded,
        count(*) FILTER (WHERE s.state='cancelled')::int AS cancelled
      FROM class_session s WHERE s.institution_id=$1 AND s.offering_id=$3 AND ${teaches}`, args),
    db.query<{ percent: number }>(`SELECT percent FROM attendance_planning_target WHERE institution_id=$1 AND offering_id=$3 AND ${teaches}
      ORDER BY revision DESC LIMIT 1`, args),
  ]);
  if (!(await db.query(`SELECT 1 WHERE ${teaches}`, args)).rowCount) return null;
  return { members: members.rows, activity: activity.rows[0], target: target.rows[0]?.percent ?? null };
}

export type SessionAttendance = { session: string; start: Date; present: number; recorded: number };

/** Teachers on the course: present and recorded counts for each conducted class, on its latest attendance revision. */
export async function sessionAttendance(scope: Scope, offering: string, limit = 30): Promise<SessionAttendance[]> {
  if (scope.role !== "faculty") return [];
  return (await db.query<SessionAttendance>(`SELECT s.id AS session,lower(s.slot) AS start,
      count(mk.*) FILTER (WHERE mk.status='present')::int AS present,count(mk.*)::int AS recorded
    FROM class_session s
    LEFT JOIN class_attendance_mark mk ON (mk.institution_id,mk.session_id)=(s.institution_id,s.id)
      AND mk.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id))
    WHERE s.institution_id=$1 AND s.offering_id=$3 AND s.state='conducted' AND ${teaches}
    GROUP BY s.institution_id,s.id ORDER BY lower(s.slot) DESC,s.id LIMIT $4`, [scope.institution, scope.account, offering, Math.min(Math.max(limit, 1), 60)])).rows;
}
