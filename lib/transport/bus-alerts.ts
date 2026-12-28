import { clockTime } from "../time-format";
import type { PoolClient } from "pg";
import { z } from "zod";
import { db } from "../db";
import { guardianTransportSql, type GuardianActor } from "../guardian";
import { deliverPush } from "../push";
import { accountInActiveDepartmentSql } from "../active-departments";
import type { Scope } from "../scope";
import { stopKey } from "./bus-list-sheet";
import { transportMemberSql } from "./catalog";
import { computeTransportEta, type RoutePoint } from "./eta";
import type { Observation } from "./osmand";
import { clip } from "./rider-phone-alerts";

// Bus alerts (11 Dec). Two things reach everyone who rides a bus, and every linked parent of a student rider, both in the
// app (notification, kind 'bus' or 'bus_eta') and as a phone wake-up (push_message, kind 'bus'):
// 1. Bus notices: whenever the office or a driver publishes a notice for a trip (delay, breakdown, route change,
//    cancellation, replacement bus, all-clear), from lib/transport/disruptions.ts.
// 2. Countdown: a heads-up when the bus is about 15, 10, 5 and 2 minutes from the person's own stop (a parent: their
//    child's stop), from the live estimate (eta.ts) of an active trip, written in the same transaction as the bus position
//    that produced it (lib/transport/telemetry.ts). Each threshold at most once per person, trip and rider followed
//    (transport_bus_countdown). No fresh position, no countdown: nothing is guessed from the timetable.
// Riders of a trip are its students (transport_trip_rider) plus the students and teachers on the bus list
// (transport_bus_rider) of every bus the office linked to the trip's route; bus-list stops are matched by their linked route stop, else by name.
// Simulated trips write the in-app items only (marked SIMULATED.), never a phone wake-up.

export const COUNTDOWN_THRESHOLDS = [15, 10, 5, 2] as const;
export type CountdownThreshold = typeof COUNTDOWN_THRESHOLDS[number];

/**
 * The heads-up to send now, or null. The due threshold is the smallest one the minutes left fit under ("about": half a
 * minute of slack), so a bus first seen 7 minutes out sends the 10-minute alert and not the 15. Nothing is sent when that
 * threshold, or any smaller one, was already sent: a bus that slows down never repeats an earlier, larger heads-up.
 */
export function countdownThreshold(minutesLeft: number, sent: readonly number[]): CountdownThreshold | null {
  if (!Number.isFinite(minutesLeft) || minutesLeft < 0) return null;
  const due = [...COUNTDOWN_THRESHOLDS].reverse().find(t => minutesLeft <= t + 0.5) ?? null;
  if (due === null || sent.some(s => s <= due)) return null;
  return due;
}

export type BusRider = { account: string; kind: "student" | "faculty"; name: string; stop: string | null; routeStop: string | null; bus: string;
  locale: "en" | "kn"; phone: boolean; reminders: boolean };
export type ParentLink = { guardian: string; student: string; link: string };
export type BusRecipient = { account: string; role: "student" | "faculty" | "guardian"; rider: BusRider; link: string | null };

/**
 * Everyone one bus message goes to: each rider once (the trip's own rider row wins over a bus-list row of the same person),
 * then each linked parent of every student rider. `perRider` keeps one entry per parent and child (the countdown follows
 * each child's stop); without it everyone appears once (a notice is told once per person).
 */
export function busRecipients(riders: readonly BusRider[], parents: readonly ParentLink[], perRider = false): BusRecipient[] {
  const out: BusRecipient[] = [];
  const seen = new Set<string>();
  const add = (r: BusRecipient) => {
    const key = perRider ? `${r.account} ${r.rider.account}` : r.account;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(r);
  };
  const unique = new Map<string, BusRider>();
  for (const rider of riders) if (!unique.has(rider.account)) unique.set(rider.account, rider);
  for (const rider of unique.values()) add({ account: rider.account, role: rider.kind, rider, link: null });
  for (const rider of unique.values()) {
    if (rider.kind !== "student") continue;
    for (const p of parents) if (p.student === rider.account && p.guardian !== rider.account) add({ account: p.guardian, role: "guardian", rider, link: p.link });
  }
  return out;
}

/** Where a message opens: the rider's own Transport page, or the parent's page for that child. */
export function recipientUrl(institution: string, r: BusRecipient) {
  return r.role === "guardian" ? `/guardian/${r.link}` : `/transport?institution=${encodeURIComponent(institution)}&role=${r.role}#bus-alerts`;
}

type Q = Pick<PoolClient, "query">;

/** Riders of a trip (see the header), students first from the trip itself. */
export async function tripRiders(c: Q, tenant: string, trip: string): Promise<BusRider[]> {
  return (await c.query<BusRider>(`WITH t AS (SELECT t.institution_id,t.id,t.route_id,t.revision,v.label AS vehicle FROM transport_trip t
      JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id) WHERE t.institution_id=$1 AND t.id=$2)
    SELECT account,kind,name,stop,"routeStop",bus,locale,phone,reminders FROM (
      SELECT 1 AS source,r.student_id AS account,'student' AS kind,u.name,rs.label AS stop,r.stop_id::text AS "routeStop",t.vehicle AS bus,
        COALESCE(p.notice_language,'en') AS locale,COALESCE(p.phone_alerts,true) AS phone,COALESCE(p.arrival_reminders,true) AS reminders
      FROM t JOIN transport_trip_rider r ON (r.institution_id,r.trip_id)=(t.institution_id,t.id) AND r.released_at IS NULL
      JOIN "user" u ON u.id=r.student_id
      LEFT JOIN transport_route_stop rs ON (rs.institution_id,rs.route_id,rs.revision,rs.stop_id)=(t.institution_id,t.route_id,t.revision,r.stop_id)
      LEFT JOIN transport_rider_preference p ON (p.institution_id,p.student_id)=(r.institution_id,r.student_id)
      WHERE EXISTS (${transportMemberSql("r.student_id", "'student'")}) AND ${accountInActiveDepartmentSql("r.student_id")}
      UNION ALL
      SELECT 2,br.account_id,br.kind,u.name,st.label,
        (CASE WHEN b.route_id=t.route_id THEN st.route_stop_id ELSE (SELECT m.mirror_stop_id FROM transport_stop_mirror m
          WHERE (m.institution_id,m.route_id,m.stop_id,m.mirror_route_id)=(st.institution_id,b.route_id,st.route_stop_id,t.route_id)) END)::text,
        b.code,COALESCE(p.notice_language,'en'),COALESCE(p.phone_alerts,true),COALESCE(p.arrival_reminders,true)
      FROM t JOIN transport_bus b ON b.institution_id=t.institution_id AND (b.route_id=t.route_id OR b.return_route_id=t.route_id)
      JOIN transport_bus_rider br ON (br.institution_id,br.bus_id)=(b.institution_id,b.id) AND br.active AND br.account_id IS NOT NULL
      JOIN "user" u ON u.id=br.account_id
      LEFT JOIN transport_bus_stop st ON (st.institution_id,st.id)=(br.institution_id,br.stop_id) AND st.stop_order IS NOT NULL
      LEFT JOIN transport_rider_preference p ON br.kind='student' AND (p.institution_id,p.student_id)=(br.institution_id,br.account_id)
      WHERE EXISTS (${transportMemberSql("br.account_id", "br.kind")})
    ) x ORDER BY source,account`, [tenant, trip])).rows;
}

/** Linked parents of these students with an active link and a live transport grant (the guardian bus view's own checks). */
async function parentsOf(c: Q, tenant: string, students: readonly string[]): Promise<ParentLink[]> {
  if (!students.length) return [];
  return (await c.query<ParentLink>(`SELECT l.guardian_id AS guardian,l.student_id AS student,l.id::text AS link FROM guardian_link l
    WHERE l.institution_id=$1 AND l.student_id=ANY($2::text[]) AND ${guardianTransportSql("l.institution_id", "l.guardian_id", "l.student_id")}
    ORDER BY l.created_at,l.id`, [tenant, students])).rows;
}

type Outgoing = { recipient: BusRecipient; title: string; body: string; phone: boolean };
/** One in-app item per recipient for this event (idempotent), then a phone wake-up for each item actually written. */
async function deliver(c: Q, tenant: string, event: string, kind: "bus" | "bus_eta", entity: string, items: readonly Outgoing[]) {
  if (!items.length) return [];
  const written = new Set((await c.query<{ recipient_id: string }>(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
    SELECT $1,x.account,$2::bigint,$3,$4,x.title FROM unnest($5::text[],$6::text[]) AS x(account,title) ON CONFLICT DO NOTHING RETURNING recipient_id`,
  [tenant, event, kind, entity, items.map(i => i.recipient.account), items.map(i => clip(`${i.title} · ${i.body}`, 300))])).rows.map(r => r.recipient_id));
  const phones = items.filter(i => i.phone && written.has(i.recipient.account));
  if (!phones.length) return [];
  return (await c.query<{ id: string }>(`INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
    SELECT $1,x.account,x.title,x.body,x.url,'bus' FROM unnest($2::text[],$3::text[],$4::text[],$5::text[]) AS x(account,title,body,url) RETURNING id::text`,
  [tenant, phones.map(i => i.recipient.account), phones.map(i => clip(i.title, 120)), phones.map(i => clip(i.body, 300)),
    phones.map(i => recipientUrl(tenant, i.recipient))])).rows.map(r => r.id);
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

export type NoticeText = { en: { title: string; body: string }; kn: { title: string; body: string } };
/**
 * A published bus notice reaches every rider of the trip and every linked parent of a student rider, once each. Students
 * who received the notice in Transport and asked for phone alerts there already have their phone alert queued
 * (`alreadyQueued`, rider-phone-alerts.ts); a student who turned Transport phone alerts off gets the in-app item only.
 * Call after the notice's audit event is written; returns the phone messages to wake after commit (none when simulated).
 */
export async function fanOutBusNotice(c: Q, { tenant, trip, incident, sequence, event, mode, text, alreadyQueued }:
  { tenant: string; trip: string; incident: string; sequence: number; event: string; mode: string; text: NoticeText; alreadyQueued: readonly string[] }) {
  // Students told in Transport (the trip's riders, or riders who chose the route of a scheduled trip) count as riders even
  // after a cancellation released them from the trip.
  const told = (await c.query<BusRider>(`SELECT r.student_id AS account,'student' AS kind,u.name,NULL AS stop,NULL AS "routeStop",v.label AS bus,
      r.locale,COALESCE(p.phone_alerts,true) AS phone,true AS reminders
    FROM transport_disruption_receipt r JOIN "user" u ON u.id=r.student_id
    JOIN transport_trip t ON (t.institution_id,t.id)=($1::uuid,$4::uuid) JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    LEFT JOIN transport_rider_preference p ON (p.institution_id,p.student_id)=(r.institution_id,r.student_id)
    WHERE r.institution_id=$1 AND r.disruption_id=$2 AND r.notice_sequence=$3 ORDER BY r.student_id`, [tenant, incident, sequence, trip])).rows;
  const riders = [...told, ...await tripRiders(c, tenant, trip)];
  const recipients = busRecipients(riders, await parentsOf(c, tenant, [...new Set(riders.filter(r => r.kind === "student").map(r => r.account))]));
  const queued = new Set(alreadyQueued), live = mode === "live";
  const items = recipients.map((r): Outgoing => {
    const words = r.role === "student" && r.rider.locale === "kn" ? text.kn : text.en;
    const title = r.role === "guardian" ? `${firstName(r.rider.name)}'s bus: ${words.title}` : words.title;
    return { recipient: r, title, body: words.body, phone: live && !queued.has(r.account) && (r.role !== "student" || r.rider.phone) };
  });
  return deliver(c, tenant, event, "bus", incident, items);
}

/**
 * One message to everyone who rides these routes, however many trips it is about: students who chose a stop there, everyone on
 * the bus list of their buses, and the linked parents. For the office's own press about a holiday (week-trips.ts); making a
 * trip never calls it. Returns the phone messages to wake after commit.
 */
export async function tellRoutesOfHoliday(c: Q, { tenant, event, entity, routes, text }: { tenant: string; event: string; entity: string; routes: readonly string[]; text: NoticeText }) {
  const riders = (await c.query<BusRider>(`SELECT account,kind,name,NULL AS stop,NULL AS "routeStop",bus,COALESCE(p.notice_language,'en') AS locale,
      COALESCE(p.phone_alerts,true) AS phone,true AS reminders FROM (
      SELECT x.student_id AS account,'student' AS kind,u.name,r.label AS bus FROM transport_route_choice x JOIN "user" u ON u.id=x.student_id
        JOIN transport_route r ON (r.institution_id,r.id)=(x.institution_id,x.route_id)
        WHERE x.institution_id=$1 AND x.route_id=ANY($2::uuid[]) AND ${accountInActiveDepartmentSql("x.student_id")}
      UNION ALL
      SELECT br.account_id,br.kind,u.name,b.code FROM transport_bus b JOIN transport_bus_rider br ON (br.institution_id,br.bus_id)=(b.institution_id,b.id)
          AND br.active AND br.account_id IS NOT NULL JOIN "user" u ON u.id=br.account_id
        WHERE b.institution_id=$1 AND (b.route_id=ANY($2::uuid[]) OR b.return_route_id=ANY($2::uuid[]))
    ) y LEFT JOIN transport_rider_preference p ON y.kind='student' AND (p.institution_id,p.student_id)=($1::uuid,y.account)
    WHERE EXISTS (${transportMemberSql("y.account", "y.kind")}) ORDER BY account,bus`, [tenant, routes])).rows;
  const recipients = busRecipients(riders, await parentsOf(c, tenant, [...new Set(riders.filter(r => r.kind === "student").map(r => r.account))]));
  return deliver(c, tenant, event, "bus", entity, recipients.map((r): Outgoing => {
    const words = r.role === "student" && r.rider.locale === "kn" ? text.kn : text.en;
    return { recipient: r, title: r.role === "guardian" ? `${firstName(r.rider.name)}'s bus: ${words.title}` : words.title, body: words.body,
      phone: r.role !== "student" || r.rider.phone };
  }));
}

export type RemovedStop = { account: string; name: string; bus: string; stop: string };
/**
 * Tells everyone who lost their stop to a new bus list, once each and in the app only, inside the import's transaction, and
 * keeps the lost stop so "My bus" can say so until they choose another (db/999_…_013_stop_removed.sql). `lost` may name people
 * who have a stop again by now, or name someone twice: only current students and teachers with no stop are told. A student who
 * reads notices in Kannada gets it in Kannada. Returns who was told, by name, for the office.
 */
export async function tellStopRemoved(c: PoolClient, s: Scope, lost: readonly { account: string; bus: string; label: string }[]): Promise<RemovedStop[]> {
  if (!lost.length) return [];
  const { rows } = await c.query<RemovedStop & { bus_id: string; kind: "student" | "faculty"; locale: "en" | "kn" }>(`
    SELECT DISTINCT ON (x.account) x.account,u.name,b.code AS bus,b.id AS bus_id,x.label AS stop,m.role AS kind,COALESCE(p.notice_language,'en') AS locale
    FROM unnest($2::text[],$3::uuid[],$4::text[]) WITH ORDINALITY AS x(account,bus,label,n)
    JOIN transport_bus b ON (b.institution_id,b.id)=($1::uuid,x.bus) JOIN "user" u ON u.id=x.account
    JOIN membership m ON m.institution_id=$1 AND m.account_id=x.account AND m.role IN ('student','faculty') AND m.ended_at IS NULL
    LEFT JOIN transport_rider_preference p ON m.role='student' AND (p.institution_id,p.student_id)=($1,x.account)
    LEFT JOIN transport_bus_rider r ON r.institution_id=$1 AND r.account_id=x.account AND r.active
    WHERE r.stop_id IS NULL AND (r.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM transport_choice h WHERE h.institution_id=$1 AND h.student_id=x.account))
    ORDER BY x.account,x.n,m.role DESC`, [s.institution, lost.map(x => x.account), lost.map(x => x.bus), lost.map(x => x.label)]);
  for (const r of rows) {
    await c.query(`INSERT INTO transport_stop_removal(institution_id,account_id,bus_id,label) VALUES($1,$2,$3,$4)
      ON CONFLICT(institution_id,account_id) DO UPDATE SET bus_id=EXCLUDED.bus_id,label=EXCLUDED.label,removed_at=clock_timestamp()`, [s.institution, r.account, r.bus_id, r.stop]);
    const { rows: [event] } = await c.query<{ id: string }>(`INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id)
      VALUES ($1,$2,$3,'transport.stop_removed_told',$4) RETURNING id::text`, [s.institution, s.account, r.bus_id, r.account]);
    const rider: BusRider = { account: r.account, kind: r.kind, name: r.name, stop: null, routeStop: null, bus: r.bus, locale: r.locale, phone: false, reminders: false };
    await deliver(c, s.institution, event!.id, "bus", r.bus_id, [{ recipient: { account: r.account, role: r.kind, rider, link: null }, phone: false, ...(r.locale === "kn"
      ? { title: "ನಿಮ್ಮ ನಿಲ್ದಾಣವನ್ನು ಬಸ್ ಪಟ್ಟಿಯಿಂದ ತೆಗೆಯಲಾಗಿದೆ", body: `${r.stop} (${r.bus}). ದಯವಿಟ್ಟು “My bus” ನಲ್ಲಿ ಬೇರೆ ನಿಲ್ದಾಣ ಆಯ್ಕೆ ಮಾಡಿ.` }
      : { title: "Your stop was removed from the bus list", body: `${r.stop} (${r.bus}). Choose another stop in My bus.` }) }]);
  }
  return rows.map(({ account, name, bus, stop }) => ({ account, name, bus, stop }));
}

const clock = (at: Date, timeZone: string) => clockTime(at, timeZone);
/** The countdown wording for one recipient. Kannada for students who read notices in Kannada. */
export function countdownText(r: BusRecipient, minutes: number, expected: Date, timeZone: string, simulated: boolean) {
  const stop = r.rider.stop ?? "your stop", practice = simulated ? "SIMULATED. " : "";
  if (r.role === "student" && r.rider.locale === "kn")
    return { title: `${practice}ನಿಮ್ಮ ಕಾಲೇಜು ಬಸ್ ಸಮೀಪಿಸುತ್ತಿದೆ`, body: `${stop}: ಸುಮಾರು ${Math.max(1, minutes)} ನಿಮಿಷದಲ್ಲಿ ಬರುವ ನಿರೀಕ್ಷೆಯಿದೆ.` };
  const who = r.role === "guardian" ? `${firstName(r.rider.name)}'s bus` : r.rider.bus;
  const title = minutes < 1 ? `${practice}${who} is arriving at ${stop} now` : `${practice}${who}: about ${minutes} min to ${stop}`;
  return { title, body: `Expected at ${clock(expected, timeZone)}, from the bus's live position. Times can change in traffic.` };
}

const blocking = "('breakdown','puncture','accident_injury','accident_no_injuries','route_diverted')";
/**
 * The 15, 10, 5 and 2 minute heads-ups for one accepted bus position of an active trip, inside the position's transaction
 * (the trip row is locked by the caller, so two positions of one trip never race). Needs a fresh fix on the route; a
 * blocking disruption (breakdown, diversion, accident) stops the countdown, as it stops the pickup alert. Skips stops the
 * bus has passed or recorded, students already aboard, and students who turned arrival reminders off in Transport (their
 * parents are still told). Returns the phone messages to wake after commit.
 */
export async function recordCountdownAlerts(c: Q, tenant: string, trip: string, fix: Observation, now: Date): Promise<string[]> {
  const { rows: [t] } = await c.query<{ departure: Date; mode: "live" | "simulated"; actor: string; timezone: string; stops: RoutePoint[]; recorded: string[]; aboard: string[] }>(`
    SELECT t.scheduled_departure_at AS departure,t.mode,COALESCE(t.driver_id,t.created_by) AS actor,i.timezone,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.stop_id,'label',r.label,'lat',r.lat,'lon',r.lon,'offset',r.arrival_offset_min) ORDER BY r.stop_order)
        FROM transport_route_stop r WHERE (r.institution_id,r.route_id,r.revision)=(t.institution_id,t.route_id,t.revision)),'[]') AS stops,
      ARRAY(SELECT DISTINCT e.stop_id::text FROM transport_stop_event e WHERE (e.institution_id,e.trip_id)=(t.institution_id,t.id)) AS recorded,
      ARRAY(SELECT b.student_id FROM transport_boarding b WHERE (b.institution_id,b.trip_id)=(t.institution_id,t.id)) AS aboard
    FROM transport_trip t JOIN institution i ON i.id=t.institution_id
    WHERE t.institution_id=$1 AND t.id=$2 AND t.state='active'
      AND NOT EXISTS (SELECT 1 FROM transport_disruption d WHERE (d.institution_id,d.trip_id)=(t.institution_id,t.id) AND d.state='open' AND d.kind IN ${blocking})`,
  [tenant, trip]);
  if (!t) return [];
  const eta = computeTransportEta({ departure: t.departure.toISOString(), stops: t.stops, pickup: "", now,
    fix: { lat: fix.lat, lon: fix.lon, observedAt: fix.observedAt, receivedAt: now.toISOString() } });
  if (eta.state !== "fresh") return [];
  const recorded = new Set(t.recorded), aboard = new Set(t.aboard);
  const ahead = eta.timeline.filter(s => !s.passed && s.expected && !recorded.has(s.id));
  if (!ahead.length) return [];
  const byId = new Map(ahead.map(s => [s.id, s])), byName = new Map(ahead.map(s => [stopKey(s.label), s]));
  const riders = (await tripRiders(c, tenant, trip)).filter(r => !aboard.has(r.account));
  const parents = await parentsOf(c, tenant, [...new Set(riders.filter(r => r.kind === "student").map(r => r.account))]);
  const sentRows = (await c.query<{ account_id: string; rider_id: string; threshold: number }>(
    "SELECT account_id,rider_id,threshold FROM transport_bus_countdown WHERE institution_id=$1 AND trip_id=$2", [tenant, trip])).rows;
  const sent = new Map<string, number[]>();
  for (const row of sentRows) sent.set(`${row.account_id} ${row.rider_id}`, [...sent.get(`${row.account_id} ${row.rider_id}`) ?? [], row.threshold]);

  const due = new Map<CountdownThreshold, { recipient: BusRecipient; minutes: number; expected: Date }[]>();
  for (const r of busRecipients(riders, parents, true)) {
    if (r.role !== "guardian" && !r.rider.reminders) continue;
    const stop = (r.rider.routeStop && byId.get(r.rider.routeStop)) || (r.rider.stop ? byName.get(stopKey(r.rider.stop)) : undefined);
    if (!stop?.expected) continue;
    const expected = new Date(stop.expected), left = (expected.getTime() - now.getTime()) / 60_000;
    const threshold = countdownThreshold(left, sent.get(`${r.account} ${r.rider.account}`) ?? []);
    if (threshold === null) continue;
    due.set(threshold, [...due.get(threshold) ?? [], { recipient: r, minutes: Math.max(0, Math.round(left)), expected }]);
  }
  const wake: string[] = [];
  for (const [threshold, list] of due) {
    const stored = (await c.query<{ account_id: string; rider_id: string }>(`INSERT INTO transport_bus_countdown (institution_id,trip_id,account_id,rider_id,threshold,minutes_left)
      SELECT $1,$2,x.account,x.rider,$3,x.minutes FROM unnest($4::text[],$5::text[],$6::smallint[]) AS x(account,rider,minutes)
      ON CONFLICT DO NOTHING RETURNING account_id,rider_id`, [tenant, trip, threshold, list.map(x => x.recipient.account), list.map(x => x.recipient.rider.account),
      list.map(x => Math.min(20, x.minutes))])).rows;
    const fresh = new Set(stored.map(s => `${s.account_id} ${s.rider_id}`));
    const items = list.filter(x => fresh.has(`${x.recipient.account} ${x.recipient.rider.account}`)).map((x): Outgoing => ({ recipient: x.recipient,
      ...countdownText(x.recipient, x.minutes, x.expected, t.timezone, t.mode !== "live"), phone: t.mode === "live" && (x.recipient.role !== "student" || x.recipient.rider.phone) }));
    if (!items.length) continue;
    // One audit event per threshold and position: what the in-app items point at. Metadata only.
    const { rows: [event] } = await c.query<{ id: string }>(`INSERT INTO audit_event (institution_id,actor_id,entity_id,action,revision)
      VALUES ($1,$2,$3,'transport.bus_countdown_sent',$4) RETURNING id::text`, [tenant, t.actor, trip, threshold]);
    wake.push(...await deliver(c, tenant, event.id, "bus_eta", trip, items));
  }
  return wake;
}

/** Wakes the phones for messages just committed. Best effort: anything not sent stays queued for the worker to retry. */
export async function wakeBusPhones(ids: readonly string[]) {
  if (!ids.length) return;
  try { await deliverPush({ ids: [...ids], limit: ids.length }); }
  catch (error) { console.error("Bus alert phone wake-up failed", { code: (error as { code?: string })?.code ?? "unknown" }); }
}

export type BusAlertItem = { id: string; title: string; at: Date; read: boolean };
/** A parent's own bus alerts at the link's college from the last day (notices and countdowns), newest first. */
export async function guardianBusAlerts(actor: GuardianActor, link: unknown): Promise<BusAlertItem[]> {
  if (!z.uuid().safeParse(link).success) return [];
  return (await db.query<BusAlertItem>(`SELECT n.id,n.title,n.created_at AS at,n.read_at IS NOT NULL AS read FROM guardian_link l
    JOIN notification n ON (n.institution_id,n.recipient_id)=(l.institution_id,l.guardian_id)
    WHERE l.id=$1 AND l.guardian_id=$2 AND n.kind IN ('bus','bus_eta') AND n.created_at>clock_timestamp()-interval '1 day'
      AND ${guardianTransportSql("l.institution_id", "l.guardian_id", "l.student_id")}
    ORDER BY n.created_at DESC LIMIT 20`, [link, actor.id])).rows;
}
