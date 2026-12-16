import type { PoolClient } from "pg";
import { z } from "zod";
import { WorkflowError } from "../assignments";
import { transaction } from "../db";
import { linkActiveSql, type GuardianActor } from "../guardian";
import { computeTransportEta, type RoutePoint } from "./eta";
import { tripServiceStateSql } from "./service-state";

// Design Bible row 147 (p20): a guardian sees their own linked student's bus on the route map, only while that student's
// current trip is running. Until 11 Dec guardians never saw a bus location (lib/guardian.ts guardianTransport,
// docs/TRANSPORT_PARENT_VIEW.md). This view stays OFF unless NEXUS_GUARDIAN_BUS_MAP_ENABLED is "true", so turning it on is
// a separate, deliberate step; while off, the guardian sees only the existing trip status card.
//
// Every limit is in the query, not the page:
// - the same checks guardianTransport uses: a verified, active guardian link (linkActiveSql) with a live "transport" grant,
//   locked for the read and audited with metadata only (mirrors holdAccess in lib/guardian.ts, action guardian.used.transport.map);
// - only the trip the student is an unreleased rider of, on the route the student chose, today, in this college, and only
//   while it is active (started, not yet completed or cancelled). Before and after: null, no position;
// - only the bus's last accepted position (the same position rules as the student's My Bus page), never the rider backup
//   signal from other students' phones, no history trail, no other riders, no driver, no vehicle details.

export const guardianBusMapEnabled = () => process.env.NEXUS_GUARDIAN_BUS_MAP_ENABLED === "true";

export type GuardianBusSignal = "fresh" | "recent" | "no-signal";
export type GuardianBusStop = { id: string; label: string; lat: number | null; lon: number | null; mine: boolean; passed: boolean;
  scheduled: string; expected: string | null; arrived: string | null };
export type GuardianBusMap = {
  route: string; direction: "inbound" | "outbound"; mode: "live" | "simulated"; status: "active" | "paused" | "delayed";
  stops: GuardianBusStop[]; position: { lat: number; lon: number } | null; signal: GuardianBusSignal;
  observedAt: string | null; checkedAt: string; eta: { low: number; high: number } | null;
};

const unavailable = () => new WorkflowError("This is not available.");

/** SQL: a grant row is live now and covers the record type. Same rule as lib/guardian.ts grantLiveSql. */
const grantLiveSql = (g: string, type: string) => `(${g}.revoked_at IS NULL AND clock_timestamp() >= ${g}.starts_at
  AND clock_timestamp() < ${g}.expires_at AND ${type}=ANY(${g}.record_types))`;

type Access = { institution_id: string; student_id: string; grant_id: string; timezone: string };
/** The guardian transport check from lib/guardian.ts holdAccess, for the "transport" grant: locked, re-checked and audited. */
export async function holdTransportAccess(client: PoolClient, actor: GuardianActor, link: unknown, action = "guardian.used.transport.map"): Promise<Access> {
  const id = z.uuid().safeParse(link);
  if (!id.success) throw unavailable();
  const { rows: [row] } = await client.query<Access>(`SELECT l.institution_id,l.student_id,g.id AS grant_id,i.timezone
    FROM guardian_link l JOIN guardian_grant g ON (g.institution_id,g.link_id)=(l.institution_id,l.id) JOIN institution i ON i.id=l.institution_id
    WHERE l.id=$2 AND l.guardian_id=$1 AND ${linkActiveSql("l")} AND ${grantLiveSql("g", "$3")}
    ORDER BY g.expires_at DESC LIMIT 1 FOR SHARE OF l,g`, [actor.id, id.data, "transport"]);
  if (!row) throw unavailable();
  await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id) VALUES ($1,$2,$3,$4,$5)",
    [row.institution_id, actor.id, row.grant_id, action, row.student_id]);
  return row;
}

type Fix = { lat: number; lon: number; observedAt: string; receivedAt: string };
type Row = { route: string; direction: "inbound" | "outbound"; mode: "live" | "simulated"; status: GuardianBusMap["status"];
  departure: Date; stop: string; stops: (RoutePoint & { arrival: string | null; departure: string | null })[]; fix: Fix | null };

/**
 * The guardian's view of their linked student's bus during the student's current trip, or null when there is no trip in
 * progress (or the view is switched off). Throws "This is not available." when the guardian may not see transport at all.
 */
export function guardianBusMap(actor: GuardianActor, link: unknown): Promise<GuardianBusMap | null> {
  if (!guardianBusMapEnabled()) return Promise.resolve(null);
  return transaction(async client => {
    const access = await holdTransportAccess(client, actor, link);
    const { rows: [row] } = await client.query<Row>(`SELECT r.label AS route,r.direction,t.mode,${tripServiceStateSql("t")} AS status,
        t.scheduled_departure_at AS departure,p.stop_id AS stop,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id',rs.stop_id,'label',rs.label,'lat',rs.lat,'lon',rs.lon,'offset',rs.arrival_offset_min,
            'arrival',arr.recorded_at,'departure',dep.recorded_at) ORDER BY rs.stop_order)
          FROM transport_route_stop rs
          LEFT JOIN transport_stop_event arr ON (arr.institution_id,arr.trip_id,arr.stop_id,arr.event_kind)=(t.institution_id,t.id,rs.stop_id,'arrival')
          LEFT JOIN transport_stop_event dep ON (dep.institution_id,dep.trip_id,dep.stop_id,dep.event_kind)=(t.institution_id,t.id,rs.stop_id,'departure')
          WHERE (rs.institution_id,rs.route_id,rs.revision)=(t.institution_id,t.route_id,t.revision)),'[]') AS stops,
        (SELECT jsonb_build_object('lat',x.latitude,'lon',x.longitude,'observedAt',x.observed_at,'receivedAt',x.received_at)
          FROM transport_latest_position l JOIN transport_position x ON (x.institution_id,x.id)=(l.institution_id,l.position_id)
          WHERE (l.institution_id,l.trip_id)=(t.institution_id,t.id)
            AND (x.trip_id,x.vehicle_id)=(t.id,t.vehicle_id) AND x.source=t.mode AND NOT x.quarantined
            AND x.observed_at>=t.started_at AND x.observed_at>clock_timestamp()-interval '168 hours') AS fix
      FROM transport_trip t
      JOIN transport_trip_rider p ON (p.institution_id,p.trip_id)=(t.institution_id,t.id) AND p.student_id=$2 AND p.released_at IS NULL
      JOIN transport_route_choice c ON (c.institution_id,c.student_id,c.route_id)=(t.institution_id,$2,t.route_id)
      JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id) AND r.active AND r.published_revision IS NOT NULL
      WHERE t.institution_id=$1 AND t.state='active' AND t.started_at IS NOT NULL AND t.ended_at IS NULL
        AND t.service_on=(clock_timestamp() AT TIME ZONE $3)::date AND (t.mode='simulated' OR $4::boolean)
      ORDER BY t.started_at DESC LIMIT 1`,
    [access.institution_id, access.student_id, access.timezone, process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true"]);
    if (!row || row.stops.length < 2) return null;
    return guardianBusView(row, new Date());
  });
}

/** Turns the trip row into what the guardian sees, with the same position, freshness and ETA-range rules as My Bus. */
export function guardianBusView(row: Row, now: Date): GuardianBusMap {
  const eta = computeTransportEta({ departure: row.departure.toISOString(), stops: row.stops, pickup: row.stop, fix: row.fix, now });
  const stops = eta.timeline.map((stop, i) => {
    const { arrival, departure } = row.stops[i];
    return { id: stop.id, label: stop.label, lat: stop.lat, lon: stop.lon, mine: stop.pickup, passed: stop.passed || Boolean(departure),
      scheduled: stop.scheduled, expected: arrival ? null : stop.expected, arrived: arrival };
  });
  const mine = stops.find(s => s.mine);
  // Same as riderPresentation and BusTimeline: no estimate once the bus has passed the stop, without a signal, or while the
  // trip is stopped for safety. The range's high end allows for the time since the last position.
  const minutes = mine?.expected && !mine.passed && eta.state !== "no-signal" && row.status !== "paused"
    ? Math.max(0, Math.ceil((Date.parse(mine.expected) - now.getTime()) / 60_000)) : null;
  const age = eta.observedAt ? Math.max(0, now.getTime() - Date.parse(eta.observedAt)) : null;
  const high = minutes !== null && age !== null && mine?.expected
    ? Math.max(minutes, Math.ceil((Date.parse(mine.expected) + age - now.getTime()) / 60_000)) : null;
  return { route: row.route, direction: row.direction, mode: row.mode, status: row.status, stops,
    position: eta.position, signal: eta.state as GuardianBusSignal, observedAt: eta.observedAt, checkedAt: now.toISOString(),
    eta: minutes === null ? null : { low: minutes, high: high ?? minutes } };
}
