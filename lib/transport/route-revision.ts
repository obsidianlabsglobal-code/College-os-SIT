import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { audit, WorkflowError } from "../assignments";
import type { Scope } from "../scope";

// One way to change the stops of a route in service (db/999_zzzzzzzzzzzzzzzzzz_010_route_revision_follow.sql):
// - the new list is the route's next published revision; an older revision is never edited or deleted, so a finished trip
//   keeps the stops, riders and arrivals it ran with, and a running trip carries on with the list it started with;
// - weekly services and trips that have not started move to the new revision in the same transaction;
// - a bus's trip back from college always shows the morning stops in reverse. The morning list is the one list the office
//   keeps, so whoever publishes a morning revision calls followEvening straight after, in the same transaction.
// The caller has checked the person's role and holds the routes (lockRoutes).

/** Revision numbers from here up are the map editor's drafts (route-setup-store.ts); published numbers count up from 1. */
export const draftFloor = 16_384;

export type RevisionStop = { id: string | null; label: string; lat: string | number | null; lon: string | number | null; offset: number;
  placedBy: string | null; placedAt: string | null; confirmed: boolean };
type Q = Pick<PoolClient, "query">;

// One lock order for every change to a bus and its stops, so two of them never wait on each other: buses, then routes, then
// the bus list's stops, then its riders, then route choices and trips; rows of one kind by id. NO KEY UPDATE lets a rider's own
// change point at a bus meanwhile.

/** Locks the college's buses, or only those that run these routes. */
export const lockBuses = (c: Q, tenant: string, routes: readonly string[] | null = null) => c.query(`SELECT 1 FROM transport_bus b WHERE b.institution_id=$1
  AND ($2::uuid[] IS NULL OR b.route_id=ANY($2::uuid[]) OR b.return_route_id=ANY($2::uuid[])) ORDER BY b.id FOR NO KEY UPDATE`, [tenant, routes]);
/** Locks these morning routes and their buses' trips back, after those buses. */
export async function lockRoutes(c: Q, tenant: string, routes: readonly string[]) {
  await lockBuses(c, tenant, routes);
  await c.query(`SELECT 1 FROM transport_route r WHERE r.institution_id=$1 AND (r.id=ANY($2::uuid[]) OR r.id IN (
    SELECT b.return_route_id FROM transport_bus b WHERE b.institution_id=$1 AND b.route_id=ANY($2::uuid[]))) ORDER BY r.id FOR UPDATE`, [tenant, routes]);
}

/** The route's published stop list, in order. */
export async function publishedStops(c: Q, tenant: string, route: string) {
  return (await c.query<RevisionStop & { id: string }>(`SELECT x.stop_id AS id,x.label,x.lat,x.lon,x.arrival_offset_min AS "offset",x.placed_by AS "placedBy",
      x.placed_at::text AS "placedAt",x.confirmed
    FROM transport_route r JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision)=(r.institution_id,r.id,r.published_revision)
    WHERE r.institution_id=$1 AND r.id=$2 ORDER BY x.stop_order`, [tenant, route])).rows;
}

/** Writes the stops of one revision as published and points the route at it. A stop with no id is new. Returns the stop ids. */
async function writeRevision(c: Q, tenant: string, route: string, revision: number, stops: readonly RevisionStop[]) {
  if (revision >= draftFloor) throw new WorkflowError("This route’s stops were changed too many times. Ask for a new route.");
  const rows = stops.map((x, n) => ({ ...x, id: x.id ?? randomUUID(), order: n + 1 }));
  const added = rows.filter((_, n) => stops[n]!.id === null).map(x => x.id);
  if (added.length) await c.query("INSERT INTO transport_stop(institution_id,route_id,id) SELECT $1,$2,x FROM unnest($3::uuid[]) x", [tenant, route, added]);
  await c.query("INSERT INTO transport_route_revision(institution_id,route_id,revision,published_at) VALUES($1,$2,$3,clock_timestamp())", [tenant, route, revision]);
  await c.query(`INSERT INTO transport_route_stop(institution_id,route_id,revision,stop_id,stop_order,label,lat,lon,arrival_offset_min,placed_by,placed_at,confirmed)
    SELECT $1,$2,$3,x.id,x."order",x.label,x.lat,x.lon,x."offset",x."placedBy",x."placedAt",x.confirmed FROM jsonb_to_recordset($4::jsonb)
      AS x(id uuid,"order" smallint,label text,lat numeric,lon numeric,"offset" smallint,"placedBy" text,"placedAt" timestamptz,confirmed boolean)`,
  [tenant, route, revision, JSON.stringify(rows)]);
  await c.query("UPDATE transport_route SET published_revision=$3 WHERE institution_id=$1 AND id=$2", [tenant, route, revision]);
  return rows.map(x => x.id);
}

export type RevisionMove = { gone?: string; kept?: string; departureFrom?: string; departureTo?: string };
/** Publishes the next revision of a route and moves its weekly services and coming trips to it. */
export async function publishRevision(c: PoolClient, s: Scope, route: string, stops: readonly RevisionStop[], move: RevisionMove = {}) {
  const { rows: [r] } = await c.query<{ revision: number | null }>("SELECT published_revision AS revision FROM transport_route WHERE institution_id=$1 AND id=$2 FOR UPDATE",
    [s.institution, route]);
  if (!r) throw new WorkflowError("This route is unavailable.");
  const revision = (r.revision ?? 0) + 1;
  const ids = await writeRevision(c, s.institution, route, revision, stops);
  await c.query("SELECT public.transport_follow_revision($1,$2,$3,$4,$5::time,$6::time)",
    [s.institution, route, move.gone ?? null, move.kept ?? null, move.departureFrom ?? null, move.departureTo ?? null]);
  await audit(c, s, route, "transport.stops_published", revision);
  return ids;
}

/** The morning stops as the trip back runs them: reversed, `lead` minutes from college to the first drop, then the morning
 * minutes between stops, with the morning stops' places. */
const reversed = (morning: readonly RevisionStop[], lead: number) => {
  const last = Math.max(...morning.map(x => x.offset));
  return [...morning].reverse().map(x => ({ ...x, offset: Math.min(1439, lead + last - x.offset) }));
};
const linkMirrors = (c: Q, tenant: string, route: string, evening: string, stops: readonly string[], mirrors: readonly string[]) =>
  c.query(`INSERT INTO transport_stop_mirror(institution_id,route_id,stop_id,mirror_route_id,mirror_stop_id)
    SELECT $1,$2,x.stop,$3,x.mirror FROM unnest($4::uuid[],$5::uuid[]) AS x(stop,mirror)`, [tenant, route, evening, stops, mirrors]);

/** The first stop list of a new trip back from college, every stop mirroring its morning stop. */
export async function startEvening(c: PoolClient, s: Scope, route: string, evening: string, lead: number) {
  const list = reversed(await publishedStops(c, s.institution, route), lead);
  const ids = await writeRevision(c, s.institution, evening, 1, list.map(x => ({ ...x, id: null })));
  await linkMirrors(c, s.institution, route, evening, list.map(x => x.id!), ids);
  await audit(c, s, evening, "transport.stops_published", 1);
}

const key = (x: RevisionStop) => JSON.stringify([x.id, x.label, x.lat === null ? null : Number(x.lat), x.lon === null ? null : Number(x.lon), x.offset,
  x.placedBy, x.confirmed]);

/**
 * Gives the trip back of the bus on this morning route the revision that matches the morning's published stops. Nothing is
 * written when it already matches. The minutes from college to the first drop stay as they are. `joined` names the evening
 * stop of a stop just joined and the morning stop it went into. A running evening trip keeps the list it started with.
 * Riders who chose an evening stop that is no longer on the list: `lost` says whether to refuse or to clear their choice.
 * Returns the choices it cleared.
 */
export async function followEvening(c: PoolClient, s: Scope, route: string, { joined, lost = "clear" }:
  { joined?: { gone: string; into: string }; lost?: "clear" | "refuse" } = {}) {
  const tenant = s.institution, cleared: LostChoice[] = [];
  const { rows: evenings } = await c.query<{ id: string }>(`SELECT DISTINCT r.id FROM transport_bus b
    JOIN transport_route r ON (r.institution_id,r.id)=(b.institution_id,b.return_route_id) AND r.active AND r.published_revision IS NOT NULL
    WHERE b.institution_id=$1 AND b.route_id=$2 AND EXISTS (SELECT 1 FROM transport_stop_mirror m
      WHERE (m.institution_id,m.route_id,m.mirror_route_id)=(b.institution_id,b.route_id,r.id))`, [tenant, route]);
  for (const { id: evening } of evenings) {
    const morning = await publishedStops(c, tenant, route), current = await publishedStops(c, tenant, evening);
    if (!morning.length || !current.length) continue;
    const mirror = new Map((await c.query<{ stop_id: string; mirror_stop_id: string }>(`SELECT stop_id,mirror_stop_id FROM transport_stop_mirror
      WHERE institution_id=$1 AND route_id=$2 AND mirror_route_id=$3`, [tenant, route, evening])).rows.map(m => [m.stop_id, m.mirror_stop_id]));
    const added = morning.filter(x => !mirror.has(x.id)).map(x => x.id);
    if (added.length) {
      const ids = added.map(() => randomUUID());
      await c.query("INSERT INTO transport_stop(institution_id,route_id,id) SELECT $1,$2,x FROM unnest($3::uuid[]) x", [tenant, evening, ids]);
      await linkMirrors(c, tenant, route, evening, added, ids);
      added.forEach((x, n) => mirror.set(x, ids[n]!));
    }
    const next = reversed(morning, Math.min(...current.map(x => x.offset))).map(x => ({ ...x, id: mirror.get(x.id!)! }));
    const kept = joined && mirror.get(joined.into);
    if (joined && kept) await c.query("UPDATE transport_choice SET stop_id=$4,changed_at=clock_timestamp() WHERE institution_id=$1 AND route_id=$2 AND stop_id=$3",
      [tenant, evening, joined.gone, kept]);
    if (JSON.stringify(next.map(key)) === JSON.stringify(current.map(key))) continue;
    cleared.push(...await clearLostChoices(c, s, evening, next.map(x => x.id), lost));
    await publishRevision(c, s, evening, next, joined && kept ? { gone: joined.gone, kept } : {});
  }
  return cleared;
}

/** A student's choice that was cleared, with the name the stop last had. */
export type LostChoice = { account: string; label: string };
/** Choices on a stop that is no longer on the route's list would ride no trip: refuse the change, or clear them and return them. */
export async function clearLostChoices(c: PoolClient, s: Scope, route: string, stops: readonly string[], lost: "clear" | "refuse"): Promise<LostChoice[]> {
  const where = "institution_id=$1 AND route_id=$2 AND NOT (stop_id=ANY($3::uuid[]))", args = [s.institution, route, stops];
  if (lost === "refuse") {
    if ((await c.query(`SELECT 1 FROM transport_choice WHERE ${where} LIMIT 1`, args)).rowCount)
      throw new WorkflowError("Keep stops currently selected by riders, or move those riders before removing the stops.");
    return [];
  }
  const { rows } = await c.query<LostChoice>(`DELETE FROM transport_choice WHERE ${where} RETURNING student_id AS account,
    (SELECT x.label FROM transport_route_stop x WHERE (x.institution_id,x.route_id,x.stop_id)=(transport_choice.institution_id,transport_choice.route_id,transport_choice.stop_id)
      AND x.revision<${draftFloor} ORDER BY x.revision DESC LIMIT 1) AS label`, args);
  for (const r of rows) await audit(c, s, route, "transport.choice_cleared", undefined, r.account);
  return rows;
}
