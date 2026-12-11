import { db } from "./db";
import type { Scope } from "./scope";
import { accountInActiveDepartmentSql } from "./active-departments";
import { transportMemberSql } from "./transport/catalog";
import { replacementAvailableSql } from "./transport/confirmed-alternative";

// Campus-extra lane (11 Dec): read-only views over records the app already keeps. Each query repeats the scoping of the page or
// lib it sits beside, so nobody sees more than they do today.

/** The college's own name, for "From" on a sports trip (college vehicles leave from the college). Current members only. */
export async function collegeName(scope: Scope) {
  return (await db.query<{ name: string }>(`SELECT i.name FROM institution i WHERE i.id=$1
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=i.id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`,
  [scope.institution, scope.account, scope.role])).rows[0]?.name ?? null;
}

export type AlternateRoute = { incident: string; kind: string; route: string; stop: string; mode: string; delay_minutes: number | null;
  delayed_eta: Date | null; update_by: Date | null; update_overdue: boolean; expires_at: Date | null; published_at: Date;
  alternative: string | null; board_at: string | null; vehicle: string | null };

/** Row 224: the structured fields behind a rider's current bus notice (route, stop, delay, promised update and, when the office has
 *  announced one, the replacement route and its meeting stop). Same reach as riderDisruptions and riderReplacements: a current student
 *  with a receipt for the latest notice of an open disruption in the last seven days, live trips only when live transport is on.
 *  No vehicle position is read here. */
export async function riderAlternateRoutes(s: Scope): Promise<AlternateRoute[]> {
  if (s.role !== "student") return [];
  return (await db.query<AlternateRoute>(`SELECT d.id AS incident,d.kind,r.label AS route,st.label AS stop,ot.mode,n.delay_minutes,n.delayed_eta,
      n.update_by,COALESCE(n.update_by<=clock_timestamp(),false) AS update_overdue,n.expires_at,n.published_at,alt.route AS alternative,alt.stop AS board_at,alt.vehicle
    FROM transport_disruption d
    JOIN transport_trip ot ON (ot.institution_id,ot.id)=(d.institution_id,d.trip_id)
    JOIN transport_route r ON (r.institution_id,r.id)=(d.institution_id,d.route_id)
    JOIN transport_route_stop st ON (st.institution_id,st.route_id,st.revision,st.stop_id)=(d.institution_id,d.route_id,d.revision,d.stop_id)
    JOIN transport_disruption_notice n ON (n.institution_id,n.disruption_id,n.sequence)=(d.institution_id,d.id,d.latest_sequence)
    LEFT JOIN LATERAL (SELECT rr.label AS route,ss.label AS stop,v.label AS vehicle FROM transport_replacement x
        JOIN transport_trip t ON (t.institution_id,t.id)=(x.institution_id,x.replacement_trip_id)
        JOIN transport_route rr ON (rr.institution_id,rr.id)=(t.institution_id,t.route_id)
        JOIN transport_route_stop ss ON (ss.institution_id,ss.route_id,ss.revision,ss.stop_id)=(x.institution_id,x.route_id,x.revision,x.stop_id)
        JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      WHERE (x.institution_id,x.disruption_id)=(d.institution_id,d.id) AND x.announced_at IS NOT NULL AND x.announced_sequence=d.latest_sequence
        AND t.state='active' AND (t.mode='simulated' OR $3::boolean) AND ${replacementAvailableSql("t.id", "x.stop_id", "x.disruption_id")}) alt ON true
    WHERE d.institution_id=$1 AND d.state='open' AND (ot.mode='simulated' OR $3::boolean)
      AND n.published_at>clock_timestamp()-interval '7 days' AND (n.expires_at IS NULL OR n.expires_at>clock_timestamp())
      AND EXISTS (SELECT 1 FROM transport_disruption_receipt rc WHERE (rc.institution_id,rc.disruption_id,rc.notice_sequence)=(n.institution_id,n.disruption_id,n.sequence)
        AND rc.student_id=$2)
      AND EXISTS (${transportMemberSql("$2", "'student'")}) AND ${accountInActiveDepartmentSql("$2")}
    ORDER BY n.published_at DESC LIMIT 10`, [s.institution, s.account, process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true"])).rows;
}

export type VerifiedEmergency = { id: string; procedure: string; channel: "in_app" | "transport_desk"; approved_by: string; approved_at: Date };

/** Row 227: the emergency instructions in force, with who approved them and when. Only principal-approved, unretired guidance counts as
 *  verified; same reach as transportGuidance. Nothing here is typed in by this view: no phone number or contact is added. */
export async function verifiedEmergency(s: Scope): Promise<VerifiedEmergency | null> {
  if (!["student", "driver", "transport", "principal"].includes(s.role)) return null;
  return (await db.query<VerifiedEmergency>(`SELECT x.id,x.procedure,x.channel,u.name AS approved_by,x.approved_at
    FROM transport_emergency_guidance x JOIN "user" u ON u.id=x.approved_by
    WHERE x.institution_id=$1 AND x.approved_at IS NOT NULL AND x.retired_at IS NULL AND x.declined_at IS NULL
      AND EXISTS (${transportMemberSql("$2", "$3")}) AND ($3<>'student' OR ${accountInActiveDepartmentSql("$2")})
    ORDER BY x.approved_at DESC LIMIT 1`, [s.institution, s.account, s.role])).rows[0] ?? null;
}

export type MapOutcome = { id: string; code: string; statement: string; concepts: string[]; assessments: number };

/** Row 341: the approved course outcomes of an offering's course, each with its approved concepts and how many published assignments of
 *  this offering are tagged with it. Read access is the course plan's: own active roster (student or teacher) or the department head. */
export async function courseOutcomeMap(scope: Scope, offering: string): Promise<MapOutcome[]> {
  return (await db.query<MapOutcome>(`SELECT k.id,k.code,k.statement,
      ARRAY(SELECT cc.name FROM course_concept cc WHERE (cc.institution_id,cc.course_outcome_id)=(k.institution_id,k.id) AND cc.state='approved'
        ORDER BY lower(cc.name) LIMIT 12) AS concepts,
      (SELECT count(*)::int FROM assessment_outcome ao JOIN assignment a ON (a.institution_id,a.id)=(ao.institution_id,ao.assignment_id)
        WHERE (ao.institution_id,ao.course_outcome_id)=(k.institution_id,k.id) AND a.offering_id=o.id AND a.published_at IS NOT NULL) AS assessments
    FROM offering o JOIN course_outcome k ON (k.institution_id,k.course_id)=(o.institution_id,o.course_id) AND k.state='approved'
    WHERE o.institution_id=$1 AND o.id=$4 AND (EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=o.institution_id AND r.offering_id=o.id AND r.account_id=$2 AND r.role=$3 AND $3 IN ('student','faculty')
          AND r.ended_at IS NULL AND m.ended_at IS NULL)
      OR ($3='hod' AND EXISTS (SELECT 1 FROM course c JOIN membership h ON h.institution_id=c.institution_id AND h.department_id=c.department_id
        WHERE (c.institution_id,c.id)=(o.institution_id,o.course_id) AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL)))
    ORDER BY length(k.code),k.code`, [scope.institution, scope.account, scope.role, offering])).rows;
}
