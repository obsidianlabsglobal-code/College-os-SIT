import type { PoolClient } from "pg";
import { audit } from "./assignments";
import { batchVisible } from "./lab-batches";
import type { Scope } from "./scope";

const campusStop = (trip: string, field: "stop_id" | "arrival_offset_min") =>
  `(SELECT x.${field} FROM transport_route_stop x
    WHERE (x.institution_id,x.route_id,x.revision)=(${trip}.institution_id,${trip}.route_id,${trip}.revision)
    ORDER BY x.stop_order DESC LIMIT 1)`;

// A campus arrival is the staff-recorded arrival at the final stop of this exact inbound trip revision.
const campusArrival = (trip: string) => `(SELECT a.recorded_at FROM transport_stop_event a
  WHERE (a.institution_id,a.trip_id,a.route_id,a.revision)=(${trip}.institution_id,${trip}.id,${trip}.route_id,${trip}.revision)
    AND a.event_kind='arrival' AND a.stop_id=${campusStop("a","stop_id")})`;

/** Preserve the original policy receipt; authoritative earlier arrival supersedes a provisional excuse on read. */
export const hasBusExcuse = (mark: string) => `EXISTS (SELECT 1 FROM class_bus_delay_excuse e
  JOIN class_session sched ON (sched.institution_id,sched.id)=(e.institution_id,e.session_id)
  JOIN transport_trip trip ON (trip.institution_id,trip.id)=(e.institution_id,e.trip_id)
  WHERE (e.institution_id,e.session_id,e.student_id)=(${mark}.institution_id,${mark}.session_id,${mark}.student_id)
    AND coalesce(${campusArrival("trip")}>lower(sched.slot),true))`;

/** Call only inside the authorized attendance or published-disruption transaction. */
export async function applyBusDelayExcuses(client: PoolClient, scope: Scope, source:
  { session: string; incident?: never } | { incident: string; session?: never }) {
  if (source.session ? scope.role !== "faculty" : scope.role !== "transport" && scope.role !== "driver") return;
  const args = [scope.institution, scope.account, scope.role, source.session ?? null, source.incident ?? null];
  // Acquire session locks in one stable order before evaluating the latest observation. Attendance uses the same lock.
  // For the incident writer repeat the read in a separate statement so it can see a mark committed while waiting.
  if (source.incident) await client.query(`SELECT s.id FROM class_session s
    JOIN transport_disruption d ON d.institution_id=s.institution_id AND d.id=$5
    JOIN transport_trip t ON (t.institution_id,t.id)=(d.institution_id,d.trip_id)
    WHERE s.institution_id=$1 AND s.state IN ('published','conducted')
      AND lower(s.slot) >= (t.service_on::timestamp AT TIME ZONE 'Asia/Kolkata')
      AND lower(s.slot) < ((t.service_on+1)::timestamp AT TIME ZONE 'Asia/Kolkata')
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND ($4::uuid IS NULL OR s.id=$4)
      AND EXISTS (SELECT 1 FROM roster r JOIN transport_boarding b
        ON (b.institution_id,b.student_id)=(r.institution_id,r.account_id)
        WHERE r.institution_id=s.institution_id AND r.offering_id=s.offering_id AND r.role='student'
          AND r.ended_at IS NULL AND b.trip_id=t.id)
    ORDER BY s.id FOR UPDATE OF s`, args);
  const { rows } = await client.query<{ session_id: string; student_id: string; original_revision: number }>(`
    INSERT INTO class_bus_delay_excuse
      (institution_id,session_id,student_id,incident_id,trip_id,notice_sequence,service_on,original_revision)
    SELECT DISTINCT ON (s.id,obs.student_id,d.id)
      s.institution_id,s.id,obs.student_id,d.id,t.id,n.sequence,t.service_on,obs.revision
    FROM class_session s
    JOIN class_attendance_mark obs ON (obs.institution_id,obs.session_id)=(s.institution_id,s.id)
      AND obs.revision=(SELECT max(v.revision) FROM class_attendance_revision v
        WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id))
    JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(s.institution_id,s.offering_id,obs.student_id)
      AND r.role='student' AND r.ended_at IS NULL
    JOIN membership student ON (student.institution_id,student.account_id,student.role)=(r.institution_id,r.account_id,r.role)
      AND student.ended_at IS NULL
    JOIN transport_boarding b ON (b.institution_id,b.student_id)=(s.institution_id,obs.student_id)
    JOIN transport_trip t ON (t.institution_id,t.id)=(b.institution_id,b.trip_id)
      AND t.service_on=(lower(s.slot) AT TIME ZONE 'Asia/Kolkata')::date AND t.state IN ('active','completed')
    JOIN transport_route tr ON (tr.institution_id,tr.id)=(t.institution_id,t.route_id) AND tr.direction='inbound'
    JOIN transport_disruption d ON (d.institution_id,d.trip_id)=(t.institution_id,t.id)
      AND d.kind<>'trip_cancelled' AND d.state<>'cancelled'
    JOIN transport_disruption_notice n ON (n.institution_id,n.disruption_id)=(d.institution_id,d.id)
      AND n.delay_minutes>0 AND n.stage IN ('initial','update') AND n.published_at<upper(s.slot)
    JOIN transport_disruption_receipt p ON (p.institution_id,p.disruption_id,p.notice_sequence,p.student_id)
      =(n.institution_id,n.disruption_id,n.sequence,b.student_id) AND p.audience='aboard'
    WHERE s.institution_id=$1 AND s.state IN ('published','conducted') AND obs.status='present'
      AND obs.observed_late AND NOT obs.teacher_counts_late
      AND t.scheduled_departure_at+${campusStop("t","arrival_offset_min")}*interval '1 minute'<=lower(s.slot)
      AND coalesce(${campusArrival("t")},n.delayed_eta)>lower(s.slot)
      AND b.boarded_at <= n.published_at AND b.boarded_at >= t.started_at
      AND (b.boarded_at AT TIME ZONE 'Asia/Kolkata')::date=t.service_on
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND (($3='faculty' AND s.faculty_id=$2 AND s.id=$4 AND EXISTS (
        SELECT 1 FROM roster fac WHERE (fac.institution_id,fac.offering_id,fac.account_id)=(s.institution_id,s.offering_id,$2)
          AND fac.role='faculty' AND fac.ended_at IS NULL))
        OR ($3='transport' AND d.id=$5)
        OR ($3='driver' AND d.id=$5 AND d.created_by=$2 AND t.driver_id=$2))
      AND NOT EXISTS (SELECT 1 FROM class_session earlier JOIN roster er
        ON (er.institution_id,er.offering_id)=(earlier.institution_id,earlier.offering_id)
        AND er.account_id=obs.student_id AND er.role='student' AND er.ended_at IS NULL
        WHERE earlier.institution_id=s.institution_id AND earlier.state IN ('published','conducted')
          AND (lower(earlier.slot),earlier.id)<(lower(s.slot),s.id)
          AND (lower(earlier.slot) AT TIME ZONE 'Asia/Kolkata')::date=t.service_on
          AND ${batchVisible("earlier","obs.student_id")})
    ORDER BY s.id,obs.student_id,d.id,n.sequence
    ON CONFLICT DO NOTHING RETURNING session_id,student_id,original_revision`, args);
  for (const row of rows) await audit(client, scope, row.session_id, "attendance.bus_delay_excused", row.original_revision, row.student_id);
}
