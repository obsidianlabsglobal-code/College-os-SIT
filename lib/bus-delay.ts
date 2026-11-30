import { db } from "./db";
import type { Scope } from "./scope";

// Integration-owned attendance adapter for bus delays (contract: docs/TRANSPORT_DISRUPTIONS_5B.md).
// For the teacher of a class, a student gets a "bus delayed" note when all hold:
//   - the student's boarding is recorded on an inbound trip that ran on the class's local date (boarding, not route membership);
//   - a disruption was raised on that trip before the class ended;
//   - this class is the student's first published or conducted class that day.
// The note is computed on read and changes no mark: the teacher's decision stands and the original record is untouched.
// Only the time it was reported is shown, never the incident kind, location, injuries or other riders.
export type BusDelayNote = { student_id: string; reported_at: Date };

/** SQL ($1 institution, $2 actor, $3 session): students whose bus delay covers this class, under the rule above. `actor` must use $2. */
export const busDelayCovered = (actor: string) => `SELECT r.account_id AS student_id,min(d.created_at) AS reported_at
    FROM class_session s
    JOIN institution i ON i.id=s.institution_id
    JOIN roster r ON (r.institution_id,r.offering_id)=(s.institution_id,s.offering_id) AND r.role='student' AND r.ended_at IS NULL
    JOIN transport_trip t ON t.institution_id=s.institution_id AND t.service_on=(lower(s.slot) AT TIME ZONE i.timezone)::date AND t.state<>'cancelled'
    JOIN transport_route tr ON (tr.institution_id,tr.id)=(t.institution_id,t.route_id) AND tr.direction='inbound'
    JOIN transport_boarding b ON (b.institution_id,b.trip_id,b.student_id)=(t.institution_id,t.id,r.account_id)
    JOIN transport_disruption d ON (d.institution_id,d.trip_id)=(t.institution_id,t.id) AND d.created_at < upper(s.slot)
    WHERE s.institution_id=$1 AND s.id=$3 AND s.state IN ('published','conducted') AND ${actor}
      AND NOT EXISTS (SELECT 1 FROM class_session e JOIN roster er ON (er.institution_id,er.offering_id)=(e.institution_id,e.offering_id)
        AND er.account_id=r.account_id AND er.role='student' AND er.ended_at IS NULL
        WHERE e.institution_id=s.institution_id AND e.state IN ('published','conducted') AND lower(e.slot) < lower(s.slot)
          AND (lower(e.slot) AT TIME ZONE i.timezone)::date=(lower(s.slot) AT TIME ZONE i.timezone)::date)
    GROUP BY r.account_id`;
/** The class's own teacher (s.faculty_id) with an active faculty membership. */
export const classTeacher = `s.faculty_id=$2 AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=s.institution_id
  AND me.account_id=$2 AND me.role='faculty' AND me.ended_at IS NULL)`;

export async function busDelayNotes(scope: Scope, session: string): Promise<BusDelayNote[]> {
  if (scope.role !== "faculty") return [];
  return (await db.query<BusDelayNote>(busDelayCovered(classTeacher), [scope.institution, scope.account, session])).rows;
}

export type MenteeBusDelay = { day: string; reported_at: Date };
/**
 * FC-030 mentor view: days in the last 14 on which a current mentee's recorded boarding was on an inbound trip with a
 * disruption raised. Same evidence rule and the same privacy as the class note: the time only, nothing about the incident.
 */
export async function menteeBusDelays(scope: Scope, student: string): Promise<MenteeBusDelay[]> {
  if (scope.role !== "faculty") return [];
  return (await db.query<MenteeBusDelay>(`SELECT to_char(t.service_on,'YYYY-MM-DD') AS day,min(d.created_at) AS reported_at
    FROM mentor_assignment a
    JOIN membership me ON me.institution_id=a.institution_id AND me.account_id=a.mentor_id AND me.role='faculty' AND me.ended_at IS NULL
    JOIN membership ms ON ms.institution_id=a.institution_id AND ms.account_id=a.student_id AND ms.role='student' AND ms.ended_at IS NULL
    JOIN transport_boarding b ON b.institution_id=a.institution_id AND b.student_id=a.student_id
    JOIN transport_trip t ON (t.institution_id,t.id)=(b.institution_id,b.trip_id) AND t.state<>'cancelled' AND t.service_on >= current_date - 14
    JOIN transport_route tr ON (tr.institution_id,tr.id)=(t.institution_id,t.route_id) AND tr.direction='inbound'
    JOIN transport_disruption d ON (d.institution_id,d.trip_id)=(t.institution_id,t.id)
    WHERE a.institution_id=$1 AND a.mentor_id=$2 AND a.student_id=$3 AND a.ended_at IS NULL
    GROUP BY t.service_on ORDER BY t.service_on DESC`, [scope.institution, scope.account, student])).rows;
}
