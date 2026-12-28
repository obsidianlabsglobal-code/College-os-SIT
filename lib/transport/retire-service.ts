import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "../assignments";
import { transaction } from "../db";
import type { Scope } from "../scope";
import { tellRoutesOfHoliday, wakeBusPhones, type NoticeText } from "./bus-alerts";
import { holdTransportMember } from "./catalog";
import { untouchedTrip } from "./untouched-trip";

// Retiring a weekly service stops new trips. The trips already made for the coming days are the office's choice: cancel them too (the
// riders are told), or leave them, which is right when only the time or the bus changes: they then move to the service that is added next.
// Trips cancelled here run again when the same service is added back, so choosing "cancel" by habit loses nothing.

type Trip = { id: string; route: string; day: string; at: string; live: boolean };
const words = (locale: "en-GB" | "kn-IN", trips: readonly Trip[]) => new Intl.ListFormat(locale, { type: "conjunction" }).format([...new Set(trips.map(t => t.day))].sort()
  .map(d => `${new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${d}T00:00:00Z`))}, ${[...new Set(trips.filter(t => t.day === d).map(t => t.at))].join(", ")}`));

/** Tells the riders of these trips, once each, and returns the phone messages to wake after the commit. Trials reach nobody. */
async function tell(c: PoolClient, s: Scope, schedule: string, trips: readonly Trip[], action: string, text: (en: string, kn: string) => NoticeText) {
  const live = trips.filter(t => t.live);
  if (!live.length) return [];
  const { rows: [event] } = await c.query<{ id: string }>("INSERT INTO audit_event(institution_id,actor_id,entity_id,action,revision) VALUES($1,$2,$3,$4,$5) RETURNING id::text",
    [s.institution, s.account, schedule, action, live.length]);
  return tellRoutesOfHoliday(c, { tenant: s.institution, event: event!.id, entity: schedule, routes: [...new Set(live.map(t => t.route))], text: text(words("en-GB", live), words("kn-IN", live)) });
}

/** The transport office retires one weekly service. `trips`: "cancel" also cancels the trips already made that nobody has acted on. */
export async function retireService(s: Scope, raw: unknown): Promise<{ cancelled: number; told: boolean; left: number }> {
  const i = z.object({ schedule: z.uuid(), trips: z.enum(["cancel", "keep"]).default("keep") }).parse(raw), wake: string[] = [];
  const result = await transaction(async c => {
    await holdTransportMember(c, s, "transport");
    // The same order as making trips: the route, its services, then its trips.
    await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND id=(SELECT route_id FROM transport_schedule WHERE institution_id=$1 AND id=$2) FOR UPDATE", [s.institution, i.schedule]);
    const { rowCount } = await c.query("UPDATE transport_schedule SET active=false WHERE institution_id=$1 AND id=$2 AND active", [s.institution, i.schedule]);
    if (!rowCount) throw new WorkflowError("Transport is unavailable for this workspace or record.");
    await audit(c, s, i.schedule, "transport.schedule_retired");
    const { rows } = i.trips === "keep" ? { rows: [] } : await c.query<Trip>(`UPDATE transport_trip t SET state='cancelled',ended_at=clock_timestamp(),retired_with_service=true
      WHERE t.institution_id=$1 AND t.schedule_id=$2 AND t.scheduled_departure_at>clock_timestamp() AND ${untouchedTrip}
      RETURNING t.id,t.route_id AS route,to_char(t.service_on,'YYYY-MM-DD') AS day,to_char(t.scheduled_departure_at AT TIME ZONE 'Asia/Kolkata','FMHH12:MI AM') AS at,t.mode='live' AS live`, [s.institution, i.schedule]);
    for (const t of rows) await audit(c, s, t.id, "transport.trip_cancelled");
    wake.push(...await tell(c, s, i.schedule, rows, "transport.service_trips_cancelled", (en, kn) => ({ en: { title: "Bus trips cancelled", body: `Your bus does not run on ${en}.` },
      kn: { title: "ಕಾಲೇಜು ಬಸ್ ಇರುವುದಿಲ್ಲ", body: `${kn}: ಕಾಲೇಜು ಬಸ್ ಇರುವುದಿಲ್ಲ.` } })));
    const { rows: [{ left }] } = await c.query<{ left: number }>(`SELECT count(*)::int AS left FROM transport_trip t WHERE t.institution_id=$1 AND t.schedule_id=$2
      AND t.state IN ('scheduled','active') AND (t.state='active' OR t.scheduled_departure_at>clock_timestamp())`, [s.institution, i.schedule]);
    return { cancelled: rows.length, told: rows.some(t => t.live), left };
  });
  await wakeBusPhones(wake);
  return result;
}

/** The service was added back: the trips cancelled with it and still to come are planned again, before they move to the new time and bus.
 * The caller holds the route. Returns the phone messages to wake after the commit. */
export async function bringBackTrips(c: PoolClient, s: Scope, schedule: string): Promise<string[]> {
  // A day that became a holiday meanwhile keeps its trip cancelled, now because of the holiday: taking the holiday back makes the trip again.
  await c.query(`UPDATE transport_trip t SET holiday_entry_id=h.id,retired_with_service=false FROM transport_schedule o, transport_schedule n, calendar_entry h
    WHERE n.institution_id=$1 AND n.id=$2 AND o.institution_id=$1 AND o.service_id=n.service_id AND NOT o.active AND t.institution_id=$1 AND t.schedule_id=o.id AND t.state='cancelled'
      AND t.retired_with_service AND t.service_on>=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AND h.institution_id=$1 AND h.id=(SELECT x.id FROM public.transport_holiday($1,t.service_on) x)`, [s.institution, schedule]);
  const { rows } = await c.query<Trip>(`UPDATE transport_trip t SET state='scheduled',ended_at=NULL,retired_with_service=false FROM transport_schedule o, transport_schedule n
    WHERE n.institution_id=$1 AND n.id=$2 AND o.institution_id=$1 AND o.service_id=n.service_id AND NOT o.active AND t.institution_id=$1 AND t.schedule_id=o.id AND t.revision=n.revision
      AND t.state='cancelled' AND t.retired_with_service AND t.started_at IS NULL AND (t.service_on+n.departure) AT TIME ZONE 'Asia/Kolkata'>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM transport_trip x WHERE x.institution_id=$1 AND x.route_id=t.route_id AND x.service_on=t.service_on AND x.state<>'cancelled'
        AND x.scheduled_departure_at=(t.service_on+n.departure) AT TIME ZONE 'Asia/Kolkata')
    RETURNING t.id,t.route_id AS route,to_char(t.service_on,'YYYY-MM-DD') AS day,to_char(n.departure,'FMHH12:MI AM') AS at,t.mode='live' AS live`, [s.institution, schedule]);
  for (const t of rows) await audit(c, s, t.id, "transport.trip_back_with_service");
  return tell(c, s, schedule, rows, "transport.service_trips_back", (en, kn) => ({ en: { title: "Your bus runs after all", body: `Your bus runs on ${en}.` },
    kn: { title: "ಕಾಲೇಜು ಬಸ್ ಮತ್ತೆ ಇದೆ", body: `${kn}: ನಿಮ್ಮ ಬಸ್ ಇರುತ್ತದೆ.` } }));
}
