import { db } from "../db";
import type { Scope } from "../scope";
import { transportMemberSql } from "./catalog";

export type FleetGps = { id: string; bus: string; devices: number; on_trip: boolean; last_ping: Date | null; last_fix: Date | null; status: "no device" | "off duty" | "waiting" | "stale" | "receiving" };

export async function fleetGps(s: Scope): Promise<FleetGps[]> {
  if (s.role !== "transport") return [];
  return (await db.query<FleetGps>(`SELECT v.id, v.label AS bus, d.devices, a.id IS NOT NULL AS on_trip,
    p.received_at AS last_ping, p.observed_at AS last_fix,
    CASE WHEN d.devices=0 THEN 'no device' WHEN a.id IS NULL THEN 'off duty'
      WHEN p.trip_id IS DISTINCT FROM a.id THEN 'waiting'
      WHEN LEAST(p.received_at,p.observed_at)<clock_timestamp()-interval '90 seconds' THEN 'stale'
      ELSE 'receiving' END AS status
    FROM transport_vehicle v
    CROSS JOIN LATERAL (SELECT count(*)::int AS devices FROM transport_device
      WHERE institution_id=$1 AND vehicle_id=v.id AND revoked_at IS NULL) d
    LEFT JOIN transport_trip a ON a.institution_id=$1 AND a.vehicle_id=v.id AND a.state='active' AND a.mode='live'
    LEFT JOIN LATERAL (SELECT z.trip_id, z.observed_at, z.received_at FROM transport_position z
      WHERE z.institution_id=$1 AND z.vehicle_id=v.id AND z.source='live' AND NOT z.quarantined
        AND z.observed_at >= clock_timestamp()-interval '168 hours'
      ORDER BY (a.id IS NOT DISTINCT FROM z.trip_id) DESC, z.received_at DESC LIMIT 1) p ON true
    WHERE v.institution_id=$1 AND v.active AND EXISTS (${transportMemberSql("$2", "'transport'")})
    ORDER BY v.label, v.id`,[s.institution,s.account])).rows;
}
