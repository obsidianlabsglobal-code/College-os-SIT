import { db } from "./db";
import { NOTICE } from "./consent";
import type { Scope } from "./scope";
import { adoptionAreas } from "./adoption";

// Office view of how the pilot is going: who is waiting, who has not accepted the notice, who cannot sign in, and how
// many phones get bus alerts. Failed sign-ins are shown only for emails that belong to this college's members or requests.
export async function pilotHealth(scope: Scope) {
  if (scope.role !== "admin") return null;
  const params = [scope.institution, scope.account];
  const admin = `EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role='admin' AND a.ended_at IS NULL)`;
  const ours = `(SELECT lower(u.email) FROM "user" u WHERE u.id IN (SELECT account_id FROM membership WHERE institution_id=$1
      UNION SELECT account_id FROM signup_request WHERE institution_id=$1))`;
  const [people, pending, consent, failures, phones, departments, setup, adoption] = await Promise.all([
    db.query<{ role: string; n: number }>(`SELECT m.role,count(DISTINCT m.account_id)::int AS n FROM membership m WHERE m.institution_id=$1 AND m.ended_at IS NULL AND ${admin}
      GROUP BY m.role ORDER BY m.role`, params),
    db.query<{ section: string; waiting: number; oldest_hours: number }>(`SELECT s.name AS section,count(*)::int AS waiting,
        floor(extract(epoch FROM clock_timestamp()-min(r.created_at))/3600)::int AS oldest_hours
      FROM signup_request r JOIN section s ON (s.institution_id,s.id)=(r.institution_id,r.section_id)
      WHERE r.institution_id=$1 AND r.state='pending' AND ${admin} GROUP BY s.name ORDER BY waiting DESC,s.name`, params),
    db.query<{ required: boolean; members: number; accepted: number }>(`SELECT i.consent_required AS required,
        (SELECT count(DISTINCT m.account_id)::int FROM membership m WHERE m.institution_id=$1 AND m.ended_at IS NULL) AS members,
        (SELECT count(DISTINCT c.account_id)::int FROM consent_record c JOIN membership m ON m.institution_id=c.institution_id AND m.account_id=c.account_id AND m.ended_at IS NULL
          WHERE c.institution_id=$1 AND c.notice_version=$3) AS accepted
      FROM institution i WHERE i.id=$1 AND ${admin}`, [...params, NOTICE.version]),
    db.query<{ email: string; failures: number; last: Date }>(`SELECT f.email,count(*)::int AS failures,max(f.failed_at) AS last FROM sign_in_failure f
      WHERE f.failed_at > clock_timestamp()-interval '24 hours' AND f.email IN ${ours} AND ${admin}
      GROUP BY f.email ORDER BY failures DESC,f.email LIMIT 50`, params),
    db.query<{ phones: number; people: number }>(`SELECT count(*)::int AS phones,count(DISTINCT account_id)::int AS people FROM push_subscription
      WHERE institution_id=$1 AND ${admin}`, params),
    db.query<{ name: string; active: boolean }>(`SELECT name,active FROM department WHERE institution_id=$1 AND ${admin} ORDER BY name`, params),
    // ID-013: setup steps a college completes before its pilot, each read from the records that prove it.
    db.query<Record<string, boolean>>(`SELECT
        EXISTS (SELECT 1 FROM institution_profile p WHERE p.institution_id=$1 AND p.academic_year IS NOT NULL) AS college,
        EXISTS (SELECT 1 FROM department WHERE institution_id=$1 AND active) AS departments,
        EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND role='faculty' AND ended_at IS NULL) AS teachers,
        NOT EXISTS (SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
          JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
          WHERE o.institution_id=$1 AND NOT EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='faculty' AND r.ended_at IS NULL))
          AND EXISTS (SELECT 1 FROM offering WHERE institution_id=$1) AS courses,
        EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND role='student' AND ended_at IS NULL) AS students,
        EXISTS (SELECT 1 FROM class_session WHERE institution_id=$1 AND state IN ('published','conducted')) AS timetable,
        EXISTS (SELECT 1 FROM policy p JOIN policy_version v ON (v.institution_id,v.policy_id)=(p.institution_id,p.id) AND v.state='approved'
          WHERE p.institution_id=$1 AND p.kind='attendance') AS attendance,
        (SELECT consent_required FROM institution WHERE id=$1) AS privacy
      WHERE ${admin}`, params),
    // ID-013: adoption progress. Areas with a decision in force, how many of those its owner confirmed, current staff,
    // current staff who attended at least one training session, and help requests still waiting for an answer.
    db.query<{ decided: number; confirmed: number; staff: number; trained: number; waiting: number }>(`WITH current AS (
        SELECT DISTINCT ON (area) area,confirmed_at FROM adoption_decision WHERE institution_id=$1 ORDER BY area,version DESC),
      staff AS (SELECT DISTINCT account_id FROM membership WHERE institution_id=$1 AND role IN ('faculty','hod','principal','admin') AND ended_at IS NULL)
      SELECT (SELECT count(*)::int FROM current) AS decided,(SELECT count(*)::int FROM current WHERE confirmed_at IS NOT NULL) AS confirmed,
        (SELECT count(*)::int FROM staff) AS staff,
        (SELECT count(DISTINCT t.member_id)::int FROM training_invitation t JOIN staff ON staff.account_id=t.member_id
          WHERE t.institution_id=$1 AND t.attendance='attended') AS trained,
        (SELECT count(*)::int FROM staff_support_request WHERE institution_id=$1 AND answer IS NULL) AS waiting
      WHERE ${admin}`, params),
  ]);
  if (!consent.rows[0]) return null;
  return { people: people.rows, pending: pending.rows, consent: consent.rows[0], failures: failures.rows, phones: phones.rows[0], departments: departments.rows,
    setup: setup.rows[0] as Record<"college" | "departments" | "teachers" | "courses" | "students" | "timetable" | "attendance" | "privacy", boolean>,
    adoption: { areas: adoptionAreas.length, ...adoption.rows[0] } };
}
