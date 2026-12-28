import { z } from "zod";
import { audit, WorkflowError } from "../assignments";
import { db, transaction } from "../db";
import type { Scope } from "../scope";
import { tellRoutesOfHoliday, wakeBusPhones, type NoticeText } from "./bus-alerts";
import { holdTransportMember, transportMemberSql } from "./catalog";

// Bus trips make themselves (db/999_zzzzzzzzzzzzzzzzzz_070_trips_by_themselves.sql). The nightly pass and the office's button
// call the same database function, which leaves out the days the College OS calendar marks as a holiday. This file holds what
// the office sees and decides about that: how far trips are made, the switch, and trips that a new holiday left behind.
//
// A holiday added after its trips were made never cancels them by itself. A holiday can be for classes only while buses run
// for an examination, it can be corrected an hour later, and a cancelled bus has to be told to the people waiting for it. So
// the office gets one button per holiday, and its press is what tells the riders.

export const liveTripsOn = () => process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true";
const today = "(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date";
/** The day's holiday `h` (id, title) for a lateral join; no row on an ordinary day. */
const holidayOf = (institution: string, day: string) => `public.transport_holiday(${institution},${day}) h`;
/** A trip nobody has acted on yet: not started, no driver check, no notice, no rider or replacement tied to it. */
const untouched = `(t.state='scheduled' AND t.started_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM transport_driver_check k WHERE (k.institution_id,k.trip_id)=(t.institution_id,t.id))
  AND NOT EXISTS (SELECT 1 FROM transport_disruption k WHERE (k.institution_id,k.trip_id)=(t.institution_id,t.id))
  AND NOT EXISTS (SELECT 1 FROM transport_replacement k WHERE (k.institution_id,k.replacement_trip_id)=(t.institution_id,t.id))
  AND NOT EXISTS (SELECT 1 FROM transport_trip_rider k WHERE (k.institution_id,k.trip_id)=(t.institution_id,t.id)))`;

/** One day of the coming week. `trips`: live trips of the day that are not cancelled. `missing`: departures still to come
 * that should have a trip and have none (never on a holiday). */
export type WeekDay = { day: string; trips: number; missing: number; holiday: string | null };
export type HolidayTrips = { entry: string; title: string; days: string[]; trips: number; busy: number };
export type WeekPlan = {
  /** The office switch. The server's live switch is `liveTripsOn`. */
  automatic: boolean;
  days: WeekDay[];
  /** Trips still planned on a holiday, by holiday. `busy` ones are running, being checked or have a notice, so one tap leaves them. */
  onHoliday: HolidayTrips[];
  /** Days whose holiday was removed and whose trips run again, while the riders have not been told. */
  back: { days: string[]; trips: number };
  check: { at: Date | null; failed: boolean; late: boolean };
};

/** What the Transport page says about the coming week. Null for anyone but the transport office of a college with weekly services. */
export async function weekPlan(s: Scope): Promise<WeekPlan | null> {
  if (s.role !== "transport") return null;
  const args = [s.institution, s.account], office = `EXISTS (${transportMemberSql("$2", "'transport'")})`;
  const [setting, days, onHoliday, back] = await Promise.all([
    db.query<{ automatic: boolean; at: Date | null; failed: boolean; late: boolean }>(`SELECT
        COALESCE((SELECT x.automatic FROM transport_trip_setting x WHERE x.institution_id=$1),true) AS automatic,
        w.last_finished_at AS at,COALESCE(w.last_outcome='failed',false) AS failed,COALESCE(w.last_finished_at<clock_timestamp()-interval '30 hours',false) AS late
      FROM worker_schedule w WHERE w.key='transport-trips' AND ${office} AND EXISTS (SELECT 1 FROM transport_schedule x WHERE x.institution_id=$1 AND x.active)`, args),
    db.query<WeekDay>(`WITH w AS MATERIALIZED (SELECT * FROM public.transport_week($1))
      SELECT to_char(d.day,'YYYY-MM-DD') AS day,h.title AS holiday,
        (SELECT count(*) FROM transport_trip t WHERE t.institution_id=$1 AND t.service_on=d.day AND t.mode='live' AND t.state<>'cancelled')::int AS trips,
        (SELECT count(*) FROM w WHERE w.day=d.day AND w.holiday IS NULL AND NOT w.made)::int AS missing
      FROM (SELECT ${today}+n AS day FROM generate_series(0,6) n) d LEFT JOIN LATERAL ${holidayOf("$1", "d.day")} ON true
      ORDER BY d.day`, [s.institution]),
    db.query<HolidayTrips>(`SELECT h.id AS entry,h.title,array_agg(DISTINCT to_char(t.service_on,'YYYY-MM-DD')) AS days,
        count(*) FILTER (WHERE ${untouched})::int AS trips,count(*) FILTER (WHERE NOT ${untouched})::int AS busy
      FROM transport_trip t CROSS JOIN LATERAL ${holidayOf("t.institution_id", "t.service_on")}
      WHERE t.institution_id=$1 AND t.mode='live' AND t.state IN ('scheduled','active') AND t.service_on>=${today} AND ${office}
      GROUP BY h.id,h.title ORDER BY min(t.service_on),h.id`, args),
    db.query<{ day: string; trips: number }>(`SELECT to_char(t.service_on,'YYYY-MM-DD') AS day,count(*)::int AS trips FROM transport_trip t
      WHERE t.institution_id=$1 AND t.state='scheduled' AND t.holiday_entry_id IS NOT NULL AND t.service_on>=${today} AND ${office}
        AND NOT EXISTS (SELECT 1 FROM ${holidayOf("t.institution_id", "t.service_on")}) GROUP BY t.service_on ORDER BY t.service_on`, args),
  ]);
  const row = setting.rows[0];
  if (!row) return null;
  return { automatic: row.automatic, days: days.rows, onHoliday: onHoliday.rows,
    back: { days: back.rows.map(x => x.day), trips: back.rows.reduce((n, x) => n + x.trips, 0) }, check: { at: row.at, failed: row.failed, late: row.late } };
}

/**
 * How far the week is covered. `through`: the last day up to which nothing is missing, or null when today already lacks a trip.
 * "made": everything is there, or only the newest day waits for tonight. "short": trips stop after `through`. "gaps": a
 * trip is missing here and there (a service was added today) while later days do have trips.
 */
export function weekCover(days: readonly WeekDay[]): { state: "made" | "short" | "gaps"; through: string | null; missing: number } {
  const first = days.findIndex(d => d.missing > 0), missing = days.reduce((n, d) => n + d.missing, 0);
  const through = first < 0 ? days.at(-1)?.day ?? null : days[first - 1]?.day ?? null;
  if (first < 0 || first === days.length - 1) return { state: "made", through, missing };
  return { state: days.slice(first).some(d => d.trips > 0) ? "gaps" : "short", through, missing };
}

const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("automatic-trips"), on: z.enum(["true", "false"]) }),
  z.object({ operation: z.literal("cancel-holiday-trips"), entry: z.uuid() }),
  z.object({ operation: z.literal("tell-buses-back") }),
]);

const dayWords = (locale: "en-GB" | "kn-IN", days: readonly string[]) => {
  const words = days.map(d => new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${d}T00:00:00Z`)));
  return new Intl.ListFormat(locale, { type: "conjunction" }).format(words);
};
/** "Fri 1 Jan", or "Thu 31 Dec and Fri 1 Jan". */
export const tripDays = (days: readonly string[]) => dayWords("en-GB", days);

/** The one line the office needs: how far trips are made, and what happens next. */
export function weekWords(plan: WeekPlan): { title: string; next: string; attention: boolean } {
  const cover = weekCover(plan.days), day = cover.through && tripDays([cover.through]);
  const stopped = plan.automatic && (plan.check.late || plan.check.failed);
  const title = cover.state === "made" ? `Trips are made up to ${day}.` : cover.state === "gaps" ? `${cover.missing} ${cover.missing === 1 ? "trip is" : "trips are"} missing this week.`
    : day ? `No trips after ${day}.` : "No trips are made yet.";
  const next = !plan.automatic ? cover.state === "made" ? "Automatic trips are off, so press the button again before then." : "Automatic trips are off. Press the button to add them."
    : cover.state === "made" ? stopped ? "The last nightly check did not finish. The next one is tonight." : "Next check tonight."
      : stopped ? "The last nightly check did not run or did not finish. Press the button to add the trips now." : "They are added tonight. Press the button to add them now.";
  return { title, next, attention: cover.state !== "made" || stopped };
}

/** The office's decisions about automatic trips and holidays. Returns how many trips it touched (0 for the switch). */
export async function changeWeekTrips(s: Scope, raw: unknown): Promise<number> {
  const i = input.parse(raw), tenant = s.institution;
  const wake: string[] = [];
  const count = await transaction(async c => {
    await holdTransportMember(c, s, "transport");
    if (i.operation === "automatic-trips") {
      const on = i.on === "true";
      const { rowCount } = await c.query(`INSERT INTO transport_trip_setting(institution_id,automatic,changed_by) VALUES($1,$2,$3)
        ON CONFLICT(institution_id) DO UPDATE SET automatic=EXCLUDED.automatic,changed_by=EXCLUDED.changed_by,changed_at=clock_timestamp()
        WHERE transport_trip_setting.automatic<>EXCLUDED.automatic`, [tenant, on, s.account]);
      if (rowCount) await audit(c, s, tenant, on ? "transport.automatic_trips_on" : "transport.automatic_trips_off");
      return 0;
    }
    if (!liveTripsOn()) throw new WorkflowError("Live operation has not been authorized.");
    // The same order as making trips: the college's routes, then its trips.
    await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 ORDER BY id FOR UPDATE", [tenant]);
    const cancelling = i.operation === "cancel-holiday-trips";
    const { rows: [holiday] } = cancelling ? await c.query<{ title: string }>(`SELECT title FROM calendar_entry
      WHERE institution_id=$1 AND id=$2 AND kind='holiday' AND withdrawn_at IS NULL FOR SHARE`, [tenant, i.entry]) : { rows: [] };
    if (cancelling && !holiday) throw new WorkflowError("This holiday was changed. Reload the page.");
    type Trip = { id: string; route: string; day: string; entry: string };
    const { rows: trips } = cancelling
      ? await c.query<Trip>(`UPDATE transport_trip t SET state='cancelled',ended_at=clock_timestamp(),holiday_entry_id=$2
          WHERE t.institution_id=$1 AND t.mode='live' AND t.service_on>=${today} AND ${untouched}
            AND (SELECT h.id FROM ${holidayOf("$1", "t.service_on")})=$2
          RETURNING t.id,t.route_id AS route,to_char(t.service_on,'YYYY-MM-DD') AS day,t.holiday_entry_id AS entry`, [tenant, i.entry])
      : await c.query<Trip>(`UPDATE transport_trip t SET holiday_entry_id=NULL FROM transport_trip o
          WHERE t.institution_id=$1 AND t.state='scheduled' AND t.holiday_entry_id IS NOT NULL AND t.service_on>=${today}
            AND NOT EXISTS (SELECT 1 FROM ${holidayOf("$1", "t.service_on")}) AND (o.institution_id,o.id)=(t.institution_id,t.id)
          RETURNING t.id,t.route_id AS route,to_char(t.service_on,'YYYY-MM-DD') AS day,o.holiday_entry_id AS entry`, [tenant]);
    if (!trips.length) throw new WorkflowError(cancelling ? "No trips are left to cancel for this holiday." : "The riders were already told.");
    if (cancelling) for (const t of trips) await audit(c, s, t.id, "transport.trip_cancelled");
    const days = [...new Set(trips.map(t => t.day))].sort(), en = dayWords("en-GB", days), kn = dayWords("kn-IN", days);
    const text: NoticeText = cancelling
      ? { en: { title: `Holiday: ${holiday!.title}`, body: `College bus trips on ${en} are cancelled.` }, kn: { title: `ರಜೆ: ${holiday!.title}`, body: `${kn}: ಕಾಲೇಜು ಬಸ್ ಇರುವುದಿಲ್ಲ.` } }
      : { en: { title: "College buses run again", body: `Your bus runs on ${en} after all.` }, kn: { title: "ಕಾಲೇಜು ಬಸ್ ಮತ್ತೆ ಇದೆ", body: `${kn}: ನಿಮ್ಮ ಬಸ್ ಇರುತ್ತದೆ.` } };
    const entry = trips[0]!.entry;
    const { rows: [event] } = await c.query<{ id: string }>(`INSERT INTO audit_event(institution_id,actor_id,entity_id,action,revision)
      VALUES($1,$2,$3,$4,$5) RETURNING id::text`, [tenant, s.account, entry, cancelling ? "transport.holiday_trips_cancelled" : "transport.buses_back_told", trips.length]);
    wake.push(...await tellRoutesOfHoliday(c, { tenant, event: event!.id, entity: entry, routes: [...new Set(trips.map(t => t.route))], text }));
    return trips.length;
  });
  await wakeBusPhones(wake);
  return count;
}

export type NoBusDay = { day: string; title: string };
/** For riders and drivers: the holidays of the coming week on which a weekly service would run and no live trip does. Empty
 * when the college runs no live trips here, so nothing is said about buses this app does not know. */
export async function noBusDays(institution: string): Promise<NoBusDay[]> {
  if (!liveTripsOn()) return [];
  return (await db.query<NoBusDay>(`SELECT to_char(d.day,'YYYY-MM-DD') AS day,h.title FROM (SELECT ${today}+n AS day FROM generate_series(0,6) n) d
    CROSS JOIN LATERAL ${holidayOf("$1", "d.day")}
    WHERE EXISTS (SELECT 1 FROM transport_schedule x WHERE x.institution_id=$1 AND x.active AND x.weekday=EXTRACT(ISODOW FROM d.day))
      AND NOT EXISTS (SELECT 1 FROM transport_trip t WHERE t.institution_id=$1 AND t.service_on=d.day AND t.mode='live' AND t.state<>'cancelled')
    ORDER BY d.day`, [institution])).rows;
}
/** The title of today's holiday when no bus runs today, else null. */
export const noBusToday = (days: readonly NoBusDay[], day: string) => days.find(d => d.day === day)?.title ?? null;
