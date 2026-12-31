import { z } from "zod";
import { attendancePercentage } from "./attendance-math";
import { db } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

export async function departmentSummary(scope: Scope) {
  if (scope.role !== "hod") return [];
  return (await db.query<{ name: string; assignments: number; submissions: number; results: number; hours: number | null }>(
    `SELECT d.name, count(DISTINCT a.id)::int AS assignments, count(s.id)::int AS submissions,
       count(p.at)::int AS results, avg(extract(epoch FROM (p.at-s.submitted_at))/3600)::float8 AS hours
     FROM membership m JOIN department d ON (d.institution_id,d.id)=(m.institution_id,m.department_id)
     LEFT JOIN course c ON c.institution_id=d.institution_id AND c.department_id=d.id
     LEFT JOIN offering o ON o.institution_id=c.institution_id AND o.course_id=c.id
     LEFT JOIN assignment a ON a.institution_id=o.institution_id AND a.offering_id=o.id AND a.published_at IS NOT NULL
     LEFT JOIN submission s ON s.institution_id=a.institution_id AND s.assignment_id=a.id
     LEFT JOIN LATERAL (SELECT min(published_at) AS at FROM grade g
       WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id)) p ON true
     WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL
     GROUP BY d.id,d.name ORDER BY d.name`, [scope.institution, scope.account],
  )).rows;
}

export async function institutionSummary(scope: Scope) {
  if (scope.role !== "principal") return [];
  return (await db.query<{ name: string; assignments: number; submissions: number; results: number; open_requests: number }>(
    `SELECT i.name,
      (SELECT count(*)::int FROM assignment a WHERE a.institution_id=i.id AND a.published_at IS NOT NULL) AS assignments,
      (SELECT count(*)::int FROM submission s WHERE s.institution_id=i.id) AS submissions,
      (SELECT count(DISTINCT submission_id)::int FROM grade g WHERE g.institution_id=i.id AND g.published_at IS NOT NULL) AS results,
      (SELECT count(*)::int FROM service_request s WHERE s.institution_id=i.id AND s.status IN ('submitted','in_progress')) AS open_requests
     FROM institution i JOIN membership m ON m.institution_id=i.id
     WHERE i.id=$1 AND m.account_id=$2 AND m.role='principal' AND m.ended_at IS NULL`, [scope.institution, scope.account],
  )).rows;
}

export async function adminRequestSummary(scope: Scope) {
  if (scope.role !== "admin") return null;
  const result = await db.query<{ submitted:number; in_review:number }>(
    `SELECT count(r.id) FILTER (WHERE r.status='submitted')::int AS submitted,
            count(r.id) FILTER (WHERE r.status='in_progress')::int AS in_review
       FROM membership m LEFT JOIN service_request r ON r.institution_id=m.institution_id
      WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL
      GROUP BY m.id`, [scope.institution,scope.account]);
  return result.rows[0] ?? null;
}

/** AD-024: queue age, resolution time and rework from records, over a fixed 30-day window. */
export async function operationsReport(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  return (await db.query<{ open: number; unassigned: number; oldest_open_hours: number | null; resolved_30d: number; declined_30d: number;
    median_resolution_hours: number | null; attendance_corrections_30d: number; grade_corrections_30d: number; reopened_30d: number }>(
    `SELECT count(*) FILTER (WHERE r.status IN ('submitted','in_progress'))::int AS open,
       count(*) FILTER (WHERE r.status IN ('submitted','in_progress') AND r.assigned_to IS NULL)::int AS unassigned,
       round((extract(epoch FROM clock_timestamp()-min(r.created_at) FILTER (WHERE r.status IN ('submitted','in_progress')))/3600)::numeric,1)::float8 AS oldest_open_hours,
       count(*) FILTER (WHERE r.status='resolved' AND r.closed_at > clock_timestamp()-interval '30 days')::int AS resolved_30d,
       count(*) FILTER (WHERE r.status='declined' AND r.withdrawn_at IS NULL AND r.closed_at > clock_timestamp()-interval '30 days')::int AS declined_30d,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.closed_at-r.created_at)/3600)
         FILTER (WHERE r.withdrawn_at IS NULL AND r.closed_at > clock_timestamp()-interval '30 days'))::numeric,1)::float8 AS median_resolution_hours,
       (SELECT count(*)::int FROM class_attendance_revision v WHERE v.institution_id=$1 AND v.revision>1 AND v.recorded_at > clock_timestamp()-interval '30 days') AS attendance_corrections_30d,
       (SELECT count(*)::int FROM grade g WHERE g.institution_id=$1 AND g.revision>1 AND g.published_at > clock_timestamp()-interval '30 days') AS grade_corrections_30d,
       (SELECT count(*)::int FROM audit_event e WHERE e.institution_id=$1 AND e.action='case.reopened' AND e.occurred_at > clock_timestamp()-interval '30 days') AS reopened_30d
     FROM membership m LEFT JOIN service_request r ON r.institution_id=m.institution_id
     WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL GROUP BY m.id`,
    [scope.institution, scope.account, scope.role])).rows[0] ?? null;
}

const auditFilter = z.object({
  action: z.string().trim().max(80).regex(/^[a-z_.]*$/).default(""),
  actor: z.string().trim().max(120).default(""),
  from: z.iso.date().optional(), to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});
export type AuditFilter = z.infer<typeof auditFilter>;
export const parseAuditFilter = (raw: Record<string, unknown>) =>
  auditFilter.safeParse(Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== "" && value !== undefined)));

/** AD-022: admin-only search over audit metadata (who, what, which record, when). The two dates are whole days in the college's time zone. Payloads are never stored or shown. */
export async function auditEvents(scope: Scope, filter: AuditFilter) {
  if (scope.role !== "admin") return null;
  const { action, actor, from, to, page } = auditFilter.parse(filter);
  const rows = (await db.query<{ id: string; action: string; actor: string; actor_role: string | null; entity_id: string; revision: number | null; ref: string | null; occurred_at: Date }>(
    `SELECT e.id::text,e.action,${studentName("$1", "u.id", "u.name")} AS actor,
       (SELECT string_agg(DISTINCT am.role,', ' ORDER BY am.role) FROM membership am WHERE am.institution_id=e.institution_id AND am.account_id=e.actor_id) AS actor_role,
       e.entity_id,e.revision,e.ref,e.occurred_at
     FROM audit_event e JOIN "user" u ON u.id=e.actor_id JOIN institution i ON i.id=e.institution_id
     WHERE e.institution_id=$1 AND e.action NOT LIKE 'appraisal.%'  -- the office has no part in a teacher's appraisal (lib/appraisal.ts)
       AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
       AND ($3='' OR e.action LIKE $3 || '%') AND ($4='' OR strpos(lower(u.name),lower($4))>0
         OR e.actor_id IN (SELECT rn.account_id FROM record_name rn WHERE rn.institution_id=$1 AND strpos(lower(rn.name),lower($4))>0))
       AND ($5::date IS NULL OR e.occurred_at >= $5::date::timestamp AT TIME ZONE i.timezone) AND ($6::date IS NULL OR e.occurred_at < ($6::date + 1)::timestamp AT TIME ZONE i.timezone)
     ORDER BY e.occurred_at DESC,e.id DESC LIMIT 51 OFFSET $7`,
    [scope.institution, scope.account, action, actor, from ?? null, to ?? null, (page - 1) * 50])).rows;
  return { rows: rows.slice(0, 50), more: rows.length > 50, page };
}

export type Digest = { period_start: string; generated_at: Date; metrics: { submitted: number; resolved: number; declined: number; open_at_end: number;
  median_resolution_hours: number | null; attendance_corrections: number; result_corrections: number } };
/** AD-024: the latest scheduled weekly digest, for current admins and the principal. */
export async function latestDigest(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  return (await db.query<Digest>(`SELECT to_char(o.period_start,'YYYY-MM-DD') AS period_start,o.generated_at,o.metrics FROM operations_digest o
    JOIN membership m ON m.institution_id=o.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
    WHERE o.institution_id=$1 ORDER BY o.period_start DESC LIMIT 1`, [scope.institution, scope.account, scope.role])).rows[0] ?? null;
}

export type Indicator = { name: string; value: string; definition: string; limitation: string };
/** LE-004: a fixed set of record-derived quality measures, each shown with its definition and its limits. */
export async function qualityIndicators(scope: Scope): Promise<Indicator[]> {
  if (scope.role !== "principal" && scope.role !== "admin") return [];
  const { rows: [q] } = await db.query<{ ok: boolean; turnaround: number | null; submissions: number; published: number; present: number; marked: number;
    recorded: number; corrected: number; results: number; regraded: number; request_hours: number | null; case_hours: number | null }>(`WITH
      latest AS (SELECT session_id,max(revision) AS revision FROM class_attendance_revision WHERE institution_id=$1 GROUP BY session_id),
      marks AS (SELECT count(*) FILTER (WHERE m.status='present')::int AS present,count(*)::int AS marked FROM latest v
        JOIN class_attendance_mark m ON (m.institution_id,m.session_id,m.revision)=($1,v.session_id,v.revision))
    SELECT
      EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL) AS ok,
      (SELECT round(avg(extract(epoch FROM p.first - s.submitted_at)/3600)::numeric,1)::float8 FROM submission s
        JOIN LATERAL (SELECT min(g.published_at) AS first FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NOT NULL) p ON p.first IS NOT NULL
        WHERE s.institution_id=$1) AS turnaround,
      (SELECT count(*)::int FROM submission WHERE institution_id=$1) AS submissions,
      (SELECT count(DISTINCT submission_id)::int FROM grade WHERE institution_id=$1 AND published_at IS NOT NULL) AS published,
      (SELECT present FROM marks) AS present,(SELECT marked FROM marks) AS marked,
      (SELECT count(DISTINCT session_id)::int FROM class_attendance_revision WHERE institution_id=$1) AS recorded,
      (SELECT count(DISTINCT session_id)::int FROM class_attendance_revision WHERE institution_id=$1 AND revision>1) AS corrected,
      (SELECT count(DISTINCT submission_id)::int FROM grade WHERE institution_id=$1 AND published_at IS NOT NULL) AS results,
      (SELECT count(DISTINCT submission_id)::int FROM grade WHERE institution_id=$1 AND published_at IS NOT NULL AND revision>1) AS regraded,
      (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM closed_at-created_at)/3600))::numeric,1)::float8
        FROM service_request WHERE institution_id=$1 AND withdrawn_at IS NULL AND closed_at > clock_timestamp()-interval '90 days') AS request_hours,
      (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM closed_at-created_at)/3600))::numeric,1)::float8
        FROM case_record WHERE institution_id=$1 AND withdrawn_at IS NULL AND closed_at > clock_timestamp()-interval '90 days') AS case_hours`,
  [scope.institution, scope.account, scope.role]);
  if (!q.ok) return [];
  const pct = (a: number, b: number) => b ? `${attendancePercentage(a, b)}%` : "No records";
  const hours = (h: number | null) => h === null ? "No records" : `${h} h`;
  return [
    { name: "Result turnaround", value: hours(q.turnaround), definition: "Mean hours from submission to the first published result, all time.",
      limitation: "Ignores submissions still awaiting a result, so a backlog can make it look faster." },
    { name: "Results published", value: pct(q.published, q.submissions), definition: "Submissions with at least one published result ÷ all submissions.",
      limitation: "Recent submissions within their normal evaluation window lower the rate." },
    { name: "Attendance", value: pct(q.present, q.marked), definition: "Present marks ÷ all marks in each class's latest attendance revision.",
      limitation: "Classes without a record are excluded; this is not an eligibility calculation." },
    { name: "Attendance correction rate", value: pct(q.corrected, q.recorded), definition: "Recorded classes with more than one revision ÷ recorded classes.",
      limitation: "Counts corrections, not their cause; an accepted student request and a teacher's own fix count the same." },
    { name: "Result correction rate", value: pct(q.regraded, q.results), definition: "Published results revised after first publication ÷ published results.",
      limitation: "Unpublished draft changes are not counted." },
    { name: "Request resolution (median)", value: hours(q.request_hours), definition: "Median hours from submission to recorded outcome, last 90 days.",
      limitation: "Every kind of request counts together, such as letters, fees and examinations, and some kinds take longer than others." },
    { name: "Case closure (median)", value: hours(q.case_hours), definition: "Median hours from opening to outcome across all case kinds, last 90 days.",
      limitation: "Mixes case kinds with different urgency, such as repairs and integrity appeals." },
  ];
}

/** LE-015: estate repairs for leadership — open and reopened issues first, and resolutions that have held for 14 days. */
export async function campusOperations(scope: Scope) {
  if (scope.role !== "principal" && scope.role !== "admin") return null;
  const { rows: [summary] } = await db.query<{ ok: boolean; open: number; reopened_open: number; oldest_open_days: number | null; resolved_30d: number;
    verified_30d: number; median_close_hours: number | null }>(`SELECT
      EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL) AS ok,
      count(*) FILTER (WHERE state IN ('open','in_progress'))::int AS open,
      count(*) FILTER (WHERE state IN ('open','in_progress') AND reopened>0)::int AS reopened_open,
      round((extract(epoch FROM clock_timestamp()-min(created_at) FILTER (WHERE state IN ('open','in_progress')))/86400)::numeric,1)::float8 AS oldest_open_days,
      count(*) FILTER (WHERE state='resolved' AND closed_at > clock_timestamp()-interval '30 days')::int AS resolved_30d,
      count(*) FILTER (WHERE state='resolved' AND closed_at > clock_timestamp()-interval '30 days' AND closed_at < clock_timestamp()-interval '14 days')::int AS verified_30d,
      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM closed_at-created_at)/3600)
        FILTER (WHERE closed_at > clock_timestamp()-interval '30 days'))::numeric,1)::float8 AS median_close_hours
    FROM case_record WHERE institution_id=$1 AND kind='facility'`, [scope.institution, scope.account, scope.role]);
  if (!summary.ok) return null;
  const { rows: critical } = await db.query<{ id: string; title: string; reopened: number; age_days: number; owner: string | null }>(`SELECT k.id,k.title,k.reopened,
      round((extract(epoch FROM clock_timestamp()-k.created_at)/86400)::numeric,1)::float8 AS age_days,u.name AS owner
    FROM case_record k LEFT JOIN "user" u ON u.id=k.assigned_to
    WHERE k.institution_id=$1 AND k.kind='facility' AND k.state IN ('open','in_progress') AND (k.reopened>0 OR k.created_at < clock_timestamp()-interval '7 days' OR k.assigned_to IS NULL)
    ORDER BY k.reopened DESC,k.created_at LIMIT 20`, [scope.institution]);
  return { ...summary, critical };
}

/** LE-005: room supply against scheduled demand over the next 7 days, and sections larger than any room. Demand is classes, exams, approved
 * room bookings and confirmed club events. Time held by two of them at once (a booking made for a class) counts once. */
export async function resourcePlanning(scope: Scope) {
  if (scope.role !== "principal" && scope.role !== "admin") return null;
  const { rows: [ok] } = await db.query<{ ok: boolean }>("SELECT EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL) AS ok",
    [scope.institution, scope.account, scope.role]);
  if (!ok.ok) return null;
  const [rooms, oversized] = await Promise.all([
    // The week's use and the largest section are each worked out once for the college, then matched to the rooms.
    db.query<{ name: string; capacity: number | null; hours: number; largest: number | null }>(`WITH win AS (SELECT tstzrange(now(),now()+interval '7 days') AS w),
      held AS (SELECT x.room_id,range_agg(x.slot) AS slots FROM (
          SELECT room_id,slot FROM class_session WHERE institution_id=$1 AND state IN ('published','conducted') AND slot && (SELECT w FROM win)
          UNION ALL SELECT room_id,slot FROM exam_sitting WHERE institution_id=$1 AND state='published' AND slot && (SELECT w FROM win)
          UNION ALL SELECT resource_id,slot FROM facility_booking WHERE institution_id=$1 AND state='approved' AND slot && (SELECT w FROM win)
          UNION ALL SELECT resource_id,slot FROM resource_booking WHERE institution_id=$1 AND state='confirmed' AND slot && (SELECT w FROM win)) x GROUP BY x.room_id),
      coming AS (SELECT DISTINCT room_id,offering_id FROM class_session WHERE institution_id=$1 AND state='published' AND upper(slot) > now()),
      sizes AS (SELECT offering_id,count(*)::int AS n FROM roster WHERE institution_id=$1 AND role='student' AND ended_at IS NULL GROUP BY offering_id)
      SELECT r.name,r.capacity,round((coalesce((SELECT sum(extract(epoch FROM upper(part)-lower(part))) FROM unnest(h.slots) part),0)/3600)::numeric,1)::float8 AS hours,
        (SELECT max(z.n) FROM coming c JOIN sizes z ON z.offering_id=c.offering_id WHERE c.room_id=r.id) AS largest
      FROM campus_resource r LEFT JOIN held h ON h.room_id=r.id WHERE r.institution_id=$1 AND r.kind='room' AND r.location<>'Not recorded' ORDER BY hours DESC,r.name LIMIT 50`, [scope.institution]),
    db.query<{ course: string; section: string; students: number }>(`SELECT c.name AS course,s.name AS section,count(*)::int AS students
      FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      WHERE r.institution_id=$1 AND r.role='student' AND r.ended_at IS NULL GROUP BY o.id,c.name,s.name
      HAVING count(*) > (SELECT max(capacity) FROM campus_resource WHERE institution_id=$1 AND kind='room' AND location<>'Not recorded')
      ORDER BY students DESC`, [scope.institution])]);
  return { rooms: rooms.rows, oversized: oversized.rows };
}

export type RoomUseKind = "class" | "exam" | "booking" | "event";
export type AllocationConflicts = {
  overlaps: { room: string; first_kind: RoomUseKind; first_label: string; second_kind: RoomUseKind; second_label: string; starts_at: Date; ends_at: Date }[];
  over_capacity: { room: string; capacity: number; kind: "class" | "exam"; label: string; students: number; sittings: number; next_at: Date }[];
  pending_clashes: { room: string; starts_at: Date; ends_at: Date; clashes_with: RoomUseKind[] }[];
};
/** AGCP-008: over the next `days` days, the same room held by two different kinds of record at once (published classes,
 * published exam sittings, approved room bookings, confirmed club event bookings), classes and sittings with more enrolled
 * students than the room seats, and room requests still awaiting the office that overlap something already scheduled.
 * Office and principal only (as `resourcePlanning`); room bookings are labelled without their requester or purpose. */
export async function allocationConflicts(scope: Scope, raw: unknown = {}): Promise<AllocationConflicts | null> {
  const { days } = z.object({ days: z.number().int().min(1).max(60).default(14) }).parse(raw);
  if (scope.role !== "principal" && scope.role !== "admin") return null;
  const values = [scope.institution, scope.account, scope.role, days];
  const allowed = "EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.role IN ('admin','principal') AND m.ended_at IS NULL)";
  const { rows: [ok] } = await db.query<{ ok: boolean }>(`SELECT ${allowed} AS ok`, values.slice(0, 3));
  if (!ok.ok) return null;
  const window = "tstzrange(clock_timestamp(),clock_timestamp()+make_interval(days=>$4))";
  const occupied = `SELECT 'class' AS kind,s.id,s.room_id,s.slot,c.name||' · '||sec.name AS label FROM class_session s
      JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
      WHERE s.institution_id=$1 AND s.state IN ('published','conducted') AND s.slot && ${window}
    UNION ALL SELECT 'exam',e.id,e.room_id,e.slot,e.title FROM exam_sitting e WHERE e.institution_id=$1 AND e.state='published' AND e.slot && ${window}
    UNION ALL SELECT 'booking',b.id,b.resource_id,b.slot,'Approved room booking' FROM facility_booking b
      WHERE b.institution_id=$1 AND b.state='approved' AND b.slot && ${window}
    UNION ALL SELECT 'event',b.id,b.resource_id,b.slot,'Club event: '||ev.title FROM resource_booking b
      JOIN club_event ev ON (ev.institution_id,ev.id)=(b.institution_id,b.event_id) WHERE b.institution_id=$1 AND b.state='confirmed' AND b.slot && ${window}`;
  const [overlaps, crowded, pending] = await Promise.all([
    db.query<AllocationConflicts["overlaps"][number]>(`WITH occ AS (${occupied})
      SELECT r.name AS room,a.kind AS first_kind,a.label AS first_label,b.kind AS second_kind,b.label AS second_label,
        lower(a.slot*b.slot) AS starts_at,upper(a.slot*b.slot) AS ends_at
      FROM occ a JOIN occ b ON a.room_id=b.room_id AND a.slot && b.slot AND (a.kind,a.id::text) < (b.kind,b.id::text)
      JOIN campus_resource r ON r.institution_id=$1 AND r.id=a.room_id
      WHERE ${allowed} ORDER BY 6,1 LIMIT 40`, values),
    db.query<AllocationConflicts["over_capacity"][number]>(`SELECT * FROM (
        SELECT r.name AS room,r.capacity,'class' AS kind,c.name||' · '||sec.name AS label,
          (SELECT count(*)::int FROM roster ro WHERE (ro.institution_id,ro.offering_id)=(s.institution_id,s.offering_id) AND ro.role='student' AND ro.ended_at IS NULL) AS students,
          count(*)::int AS sittings,min(lower(s.slot)) AS next_at
        FROM class_session s JOIN campus_resource r ON (r.institution_id,r.id)=(s.institution_id,s.room_id)
        JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
        WHERE s.institution_id=$1 AND s.state='published' AND s.slot && ${window} AND r.capacity IS NOT NULL
        GROUP BY r.id,r.name,r.capacity,s.institution_id,s.offering_id,c.name,sec.name
        UNION ALL
        SELECT r.name,r.capacity,'exam',e.title,
          (SELECT count(*)::int FROM roster ro WHERE (ro.institution_id,ro.offering_id)=(e.institution_id,e.offering_id) AND ro.role='student' AND ro.ended_at IS NULL),
          1,lower(e.slot)
        FROM exam_sitting e JOIN campus_resource r ON (r.institution_id,r.id)=(e.institution_id,e.room_id)
        WHERE e.institution_id=$1 AND e.state='published' AND e.slot && ${window} AND r.capacity IS NOT NULL) x
      WHERE students > capacity AND ${allowed} ORDER BY students-capacity DESC,next_at,room LIMIT 40`, values),
    db.query<AllocationConflicts["pending_clashes"][number]>(`WITH occ AS (${occupied})
      SELECT r.name AS room,lower(b.slot) AS starts_at,upper(b.slot) AS ends_at,array_agg(DISTINCT o.kind ORDER BY o.kind) AS clashes_with
      FROM facility_booking b JOIN campus_resource r ON (r.institution_id,r.id)=(b.institution_id,b.resource_id)
      JOIN occ o ON o.room_id=b.resource_id AND o.slot && b.slot
      WHERE b.institution_id=$1 AND b.state='requested' AND b.slot && ${window} AND ${allowed}
      GROUP BY b.id,r.name,b.slot ORDER BY 2,1 LIMIT 40`, values),
  ]);
  return { overlaps: overlaps.rows, over_capacity: crowded.rows, pending_clashes: pending.rows };
}

export type ResourceDemand = { id: string; name: string; kind: string; location: string; capacity: number | null; department_hours: number;
  planned_hours: number; other_hours: number; requested_hours: number; largest_section: number | null; sessions: number };

/** HOD (AGHD-007): rooms and labs that the HOD's department uses over the next `days` days. Department hours are its
 * published or held classes and published exams; planned hours are office drafts; other hours are other departments'
 * classes and exams plus confirmed club bookings and approved room bookings (PR-023), whose time a class, an exam or a club
 * event already holds is not counted a second time; requested hours are bookings still awaiting a decision. Hours are clipped
 * to the window. `largest_section` is the largest current student roster among the department's scheduled classes there. */
export async function departmentResourceDemand(scope: Scope, days: number) {
  if (scope.role !== "hod" || !Number.isInteger(days) || days < 1 || days > 60) return [];
  const hours = (demand: string) => `round((coalesce(sum(extract(epoch FROM upper(u.slot)-lower(u.slot))) FILTER (WHERE u.demand='${demand}'),0)/3600)::numeric,1)::float8`;
  return (await db.query<ResourceDemand>(`WITH win AS (SELECT tstzrange(clock_timestamp(),clock_timestamp()+make_interval(days=>$3::int)) AS w),
    dept AS (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL),
    demand_rows AS (
      SELECT cs.room_id AS resource_id,cs.slot * (SELECT w FROM win) AS slot,
        CASE WHEN c.department_id IN (SELECT department_id FROM dept) THEN CASE WHEN cs.state='draft' THEN 'planned' ELSE 'department' END ELSE 'other' END AS demand,
        CASE WHEN c.department_id IN (SELECT department_id FROM dept) AND cs.state<>'draft' THEN (SELECT count(*)::int FROM roster ro
          WHERE (ro.institution_id,ro.offering_id)=(cs.institution_id,cs.offering_id) AND ro.role='student' AND ro.ended_at IS NULL) END AS students
      FROM class_session cs JOIN offering o ON (o.institution_id,o.id)=(cs.institution_id,cs.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE cs.institution_id=$1 AND cs.state IN ('draft','published','conducted') AND cs.slot && (SELECT w FROM win)
      UNION ALL
      SELECT e.room_id,e.slot * (SELECT w FROM win),CASE WHEN c.department_id IN (SELECT department_id FROM dept) THEN 'department' ELSE 'other' END,NULL
      FROM exam_sitting e JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE e.institution_id=$1 AND e.state='published' AND e.slot && (SELECT w FROM win)
      UNION ALL
      SELECT b.resource_id,b.slot * (SELECT w FROM win),CASE WHEN b.state='confirmed' THEN 'other' ELSE 'requested' END,NULL
      FROM resource_booking b WHERE b.institution_id=$1 AND b.state IN ('requested','confirmed') AND b.slot && (SELECT w FROM win)
      UNION ALL
      SELECT b.resource_id,free.slot,CASE WHEN b.state='approved' THEN 'other' ELSE 'requested' END,NULL
      FROM facility_booking b CROSS JOIN LATERAL unnest(tstzmultirange(b.slot * (SELECT w FROM win))
        - CASE WHEN b.state='approved' THEN coalesce((SELECT range_agg(x.slot) FROM (
          SELECT cs.slot FROM class_session cs WHERE cs.institution_id=$1 AND cs.room_id=b.resource_id AND cs.state IN ('published','conducted') AND cs.slot && b.slot
          UNION ALL SELECT e.slot FROM exam_sitting e WHERE e.institution_id=$1 AND e.room_id=b.resource_id AND e.state='published' AND e.slot && b.slot
          UNION ALL SELECT rb.slot FROM resource_booking rb WHERE rb.institution_id=$1 AND rb.resource_id=b.resource_id AND rb.state='confirmed' AND rb.slot && b.slot) x),
          '{}') ELSE '{}'::tstzmultirange END) free(slot)
      WHERE b.institution_id=$1 AND b.state IN ('requested','approved') AND b.slot && (SELECT w FROM win))
    SELECT r.id,r.name,r.kind,r.location,r.capacity,${hours("department")} AS department_hours,${hours("planned")} AS planned_hours,
      ${hours("other")} AS other_hours,${hours("requested")} AS requested_hours,max(u.students) AS largest_section,
      count(*) FILTER (WHERE u.demand IN ('department','planned'))::int AS sessions
    FROM campus_resource r JOIN demand_rows u ON u.resource_id=r.id
    WHERE r.institution_id=$1
    GROUP BY r.id,r.name,r.kind,r.location,r.capacity
    HAVING count(*) FILTER (WHERE u.demand IN ('department','planned')) > 0
    ORDER BY 6 DESC,7 DESC,r.name LIMIT 50`, [scope.institution, scope.account, days])).rows;
}

// INV-007 / INV-008 / INV-009: how records move through the college's workflows (service requests, letters, the case
// engine's kinds, attendance corrections), measured from their own timestamps. Counts, rates and durations only: never
// names, ids or text. Office and principal see the whole institution; a head of department sees only their department's
// cases and the attendance corrections of their department's courses. Medians are withheld for groups under three records.
export type FlowWorkflow = "request" | "letter" | "office_case" | "department_case" | "transport_case" | "correction";
const flowWindow = z.object({ from: z.iso.date(), to: z.iso.date(), split: z.iso.date().optional() }).strict()
  .refine(w => w.from <= w.to, "The end date must be on or after the start date.")
  .refine(w => (Date.parse(w.to) - Date.parse(w.from)) / 86400000 <= 366, "Choose a period of at most one year.")
  .refine(w => !w.split || (w.split > w.from && w.split <= w.to), "The change date must fall inside the period.");
const hours = (expression: string) => `extract(epoch FROM ${expression})/3600`;
const median = (expression: string) =>
  `CASE WHEN count(${expression}) >= 3 THEN round((percentile_cont(0.5) WITHIN GROUP (ORDER BY ${expression}))::numeric,1)::float8 END`;
const officeCase = `('grievance','facility','representation','letter','safety')`, transportCase = `('transport_incident','lost_and_found')`;
// What its sender took back before anybody acted is no work of the college: it is not in these figures.
const flowRecords = `WITH me AS (SELECT m.role,m.department_id FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3
    AND m.role IN ('admin','principal','hod') AND m.ended_at IS NULL LIMIT 1),
  win AS (SELECT ($4::date)::timestamp AT TIME ZONE i.timezone AS lo,($5::date+1)::timestamp AT TIME ZONE i.timezone AS hi,
    ($6::date)::timestamp AT TIME ZONE i.timezone AS cut FROM institution i WHERE i.id=$1),
  rec AS (
    SELECT 'request'::text AS workflow,r.id,'Students'::text AS requester,'Office'::text AS router,'Office'::text AS decider,
      r.created_at,r.assigned_at AS acted_at,r.closed_at,r.status AS state,(r.outcome IS NOT NULL) AS evidenced,0 AS reopened,
      EXISTS (SELECT 1 FROM service_request p WHERE p.institution_id=r.institution_id AND p.student_id=r.student_id AND p.id<>r.id
        AND p.status='declined' AND p.withdrawn_at IS NULL AND p.closed_at <= r.created_at AND p.closed_at > r.created_at-interval '14 days') AS resubmitted,
      NULL::uuid AS department_id
    FROM service_request r WHERE r.institution_id=$1 AND r.withdrawn_at IS NULL
    UNION ALL
    SELECT CASE WHEN k.kind='letter' THEN 'letter' WHEN k.kind IN ('support','department','integrity') THEN 'department_case'
        WHEN k.kind IN ${transportCase} THEN 'transport_case' ELSE 'office_case' END,k.id,
      CASE WHEN k.kind='support' THEN 'Department staff'
        WHEN EXISTS (SELECT 1 FROM membership s WHERE s.institution_id=k.institution_id AND s.account_id=k.opened_by AND s.role='student') THEN 'Students' ELSE 'Staff' END,
      CASE WHEN k.kind IN ${transportCase} THEN 'Transport office' WHEN k.kind IN ${officeCase} THEN 'Office' ELSE 'Head of department' END,
      CASE WHEN k.kind IN ${transportCase} THEN 'Transport office' WHEN k.kind IN ${officeCase} THEN 'Office'
        WHEN EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=k.institution_id AND h.account_id=k.assigned_to AND h.role='hod'
          AND h.department_id=k.department_id) THEN 'Head of department' ELSE 'Faculty' END,
      k.created_at,k.assigned_at,k.closed_at,k.state,(k.outcome IS NOT NULL),k.reopened,
      EXISTS (SELECT 1 FROM case_record p WHERE p.institution_id=k.institution_id AND p.kind=k.kind AND p.opened_by=k.opened_by AND p.id<>k.id
        AND p.state='declined' AND p.withdrawn_at IS NULL AND p.closed_at <= k.created_at AND p.closed_at > k.created_at-interval '14 days'),
      k.department_id
    FROM case_record k WHERE k.institution_id=$1 AND k.withdrawn_at IS NULL
    UNION ALL
    SELECT 'correction',a.id,'Students','Faculty',NULL,a.created_at,a.decided_at,a.decided_at,a.status,(a.decision_reason IS NOT NULL),0,
      EXISTS (SELECT 1 FROM attendance_correction p WHERE (p.institution_id,p.session_id,p.student_id)=(a.institution_id,a.session_id,a.student_id)
        AND p.id<>a.id AND p.status='declined' AND p.decided_at <= a.created_at AND p.decided_at > a.created_at-interval '14 days'),
      c.department_id
    FROM attendance_correction a JOIN class_session s ON (s.institution_id,s.id)=(a.institution_id,a.session_id)
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE a.institution_id=$1),
  scoped AS (SELECT rec.*,CASE WHEN rec.created_at < win.cut THEN 'before' ELSE 'after' END AS period,
      (SELECT count(*)::int FROM audit_event e JOIN job j ON (j.institution_id,j.event_id)=(e.institution_id,e.id) AND j.status='succeeded'
        WHERE e.institution_id=$1 AND e.entity_id=rec.id) AS automated
    FROM rec,win,me WHERE rec.created_at >= win.lo AND rec.created_at < win.hi
      AND (me.role<>'hod' OR (rec.department_id=me.department_id AND rec.workflow IN ('department_case','correction'))))`;
const flowArgs = (scope: Scope, raw: unknown) => {
  const window = flowWindow.parse(raw);
  const after = new Date(Date.parse(window.to) + 86400000).toISOString().slice(0, 10);
  return [scope.institution, scope.account, scope.role, window.from, window.to, window.split ?? after];
};
const flowRoles = (scope: Scope) => scope.role === "admin" || scope.role === "principal" || scope.role === "hod";

export type FlowRow = { workflow: FlowWorkflow | "all"; period: "before" | "after"; submitted: number; acted: number; closed: number; resolved: number;
  declined: number; reopened: number; resubmitted: number; unevidenced: number; first_action_hours: number | null; close_hours: number | null;
  manual_steps: number; automated_steps: number };
/** Per workflow and period (before or after an optional change date), plus an "all" row per period. */
export async function workflowFlow(scope: Scope, raw: unknown): Promise<FlowRow[]> {
  if (!flowRoles(scope)) return [];
  const first = hours("coalesce(acted_at,closed_at)-created_at"), close = hours("closed_at-created_at");
  return (await db.query<FlowRow>(`${flowRecords}
    SELECT coalesce(workflow,'all') AS workflow,period,count(*)::int AS submitted,count(coalesce(acted_at,closed_at))::int AS acted,
      count(closed_at)::int AS closed,count(*) FILTER (WHERE state IN ('resolved','accepted'))::int AS resolved,
      count(*) FILTER (WHERE state='declined')::int AS declined,count(*) FILTER (WHERE reopened>0)::int AS reopened,
      count(*) FILTER (WHERE resubmitted)::int AS resubmitted,count(*) FILTER (WHERE closed_at IS NOT NULL AND NOT evidenced)::int AS unevidenced,
      ${median(first)} AS first_action_hours,${median(close)} AS close_hours,
      sum(1+(acted_at IS NOT NULL AND workflow<>'correction')::int+(closed_at IS NOT NULL)::int)::int AS manual_steps,
      sum(automated)::int AS automated_steps
    FROM scoped GROUP BY GROUPING SETS ((workflow,period),(period)) ORDER BY 1,2`, flowArgs(scope, raw))).rows;
}

export type FlowEdge = { workflow: FlowWorkflow; from_unit: string; to_unit: string; step: "first action" | "decision"; records: number; waiting: number;
  median_hours: number | null; closed_hours: number; open_hours: number };
export type FlowTotal = { workflow: FlowWorkflow; closed: number; open: number; closed_hours: number; open_hours: number };
/** Which unit's step waits on which, with the waiting time attributed to each edge from the records' own timestamps. */
export async function workflowDependencies(scope: Scope, raw: unknown): Promise<{ edges: FlowEdge[]; totals: FlowTotal[] } | null> {
  if (!flowRoles(scope)) return null;
  const args = flowArgs(scope, raw);
  const sum = (expression: string, filter = "true") => `round((coalesce(sum(${hours(expression)}) FILTER (WHERE ${filter}),0))::numeric,1)::float8`;
  const [edges, totals] = await Promise.all([
    db.query<FlowEdge>(`${flowRecords}, edge AS (
        SELECT workflow,requester AS from_unit,router AS to_unit,'first action' AS step,created_at AS start_at,coalesce(acted_at,closed_at) AS end_at FROM scoped
        UNION ALL
        SELECT workflow,router,decider,'decision',acted_at,closed_at FROM scoped WHERE decider IS NOT NULL AND acted_at IS NOT NULL)
      SELECT workflow,from_unit,to_unit,step,count(*)::int AS records,count(*) FILTER (WHERE end_at IS NULL)::int AS waiting,
        ${median(hours("end_at-start_at"))} AS median_hours,${sum("end_at-start_at", "end_at IS NOT NULL")} AS closed_hours,
        ${sum("clock_timestamp()-start_at", "end_at IS NULL")} AS open_hours
      FROM edge GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`, args),
    db.query<FlowTotal>(`${flowRecords}
      SELECT workflow,count(closed_at)::int AS closed,count(*) FILTER (WHERE closed_at IS NULL)::int AS open,
        ${sum("closed_at-created_at", "closed_at IS NOT NULL")} AS closed_hours,${sum("clock_timestamp()-created_at", "closed_at IS NULL")} AS open_hours
      FROM scoped GROUP BY workflow ORDER BY workflow`, args)]);
  return { edges: edges.rows.sort((a, b) => b.closed_hours + b.open_hours - (a.closed_hours + a.open_hours)), totals: totals.rows };
}

/** Bible p19 SLA: open service requests by how long they have waited, and per week (last 8) how many closed and the median hours. */
export async function requestAgeing(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const args = [scope.institution, scope.account, scope.role];
  const access = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`;
  const [open, weeks] = await Promise.all([
    db.query<{ under_day: number; one_three: number; three_seven: number; over_week: number }>(`SELECT
        count(*) FILTER (WHERE age < interval '1 day')::int AS under_day, count(*) FILTER (WHERE age >= interval '1 day' AND age < interval '3 days')::int AS one_three,
        count(*) FILTER (WHERE age >= interval '3 days' AND age < interval '7 days')::int AS three_seven, count(*) FILTER (WHERE age >= interval '7 days')::int AS over_week
      FROM (SELECT clock_timestamp()-r.created_at AS age FROM service_request r WHERE r.institution_id=$1 AND r.status IN ('submitted','in_progress') AND ${access}) x`, args),
    db.query<{ week: string; closed: number; median_hours: number | null }>(`SELECT to_char(date_trunc('week',r.closed_at),'YYYY-MM-DD') AS week, count(*)::int AS closed,
        round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.closed_at-r.created_at)/3600))::numeric,1)::float8 AS median_hours
      FROM service_request r WHERE r.institution_id=$1 AND r.withdrawn_at IS NULL AND r.closed_at > date_trunc('week',clock_timestamp()) - interval '7 weeks' AND ${access}
      GROUP BY 1 ORDER BY 1`, args),
  ]);
  return { open: open.rows[0], weeks: weeks.rows };
}
