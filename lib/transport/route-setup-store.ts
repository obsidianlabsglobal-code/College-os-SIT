import { createHmac, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "../assignments";
import { db, joinTransaction, transaction } from "../db";
import type { Scope } from "../scope";
import { changeTransportCatalog, holdTransportMember, transportMemberSql } from "./catalog";
import { draftFloor, lockRoutes } from "./route-revision";
import { parseRouteSheet, sameStops, sheetErrorCount, stopListProblem, type DraftStop, type RouteSheet } from "./route-setup";

// Route drafts are ordinary route revisions that were never published: transport_route_revision.published_at stays empty
// and transport_route.published_revision never points at them, so riders, drivers, trips and every other screen keep
// reading the published revision only. Draft numbers count down from the top of the revision range, far above the
// published numbers the existing "Save ordered stop list" step counts up (1, 2, 3 ...), so the two never collide.
// Publishing a draft hands its stops to that existing step (changeTransportCatalog "publish-stops"), inside one
// transaction, so every rule it enforces (rider stops kept, schedules retired first, times increasing) still applies.
export { draftFloor };
const draftTop = 32_767;

const unavailable = () => new WorkflowError("Transport is unavailable for this workspace or record.");
const fail = (message: string): never => { throw new WorkflowError(message); };
const stopInput = z.object({ id: z.uuid().optional(), label: z.string().trim().min(1).max(120).regex(/^[^\x00-\x1f\x7f]+$/u),
  lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), offset: z.number().int().min(0).max(1439) });
const saveInput = z.object({ route: z.uuid(), after: z.number().int().min(0).max(draftTop), stops: z.array(stopInput).min(2).max(100) });
const draftInput = z.object({ route: z.uuid(), draft: z.number().int().min(draftFloor).max(draftTop) });

type StopRow = { stop_id: string; label: string; lat: string | number | null; lon: string | number | null; offset: number };
const asStops = (rows: StopRow[]): (DraftStop & { id: string })[] =>
  // A stop still waiting for its position reads as NaN, so the stop-list rules ask for one instead of reading 0, 0.
  rows.map(r => ({ id: r.stop_id, label: r.label, lat: r.lat === null ? NaN : Number(r.lat), lon: r.lon === null ? NaN : Number(r.lon), offset: r.offset }));
const stopRows = (c: Pick<PoolClient, "query">, tenant: string, route: string, revision: number) =>
  c.query<StopRow>(`SELECT stop_id,label,lat,lon,arrival_offset_min AS offset FROM transport_route_stop
    WHERE institution_id=$1 AND route_id=$2 AND revision=$3 ORDER BY stop_order`, [tenant, route, revision]).then(r => asStops(r.rows));

/** The newest draft of a route that still waits to be published, or null. */
async function pendingDraft(c: Pick<PoolClient, "query">, tenant: string, route: string, published: number | null) {
  const { rows: [d] } = await c.query<{ revision: number; published_at: Date | null; closed: boolean }>(`
    SELECT v.revision,v.published_at,EXISTS (SELECT 1 FROM audit_event e WHERE e.institution_id=v.institution_id AND e.entity_id=v.route_id
      AND e.revision=v.revision AND e.action IN ('transport.route_draft_published','transport.route_draft_discarded')) AS closed
    FROM transport_route_revision v WHERE v.institution_id=$1 AND v.route_id=$2 AND v.revision>=$3
    ORDER BY v.revision LIMIT 1`, [tenant, route, draftFloor]);
  if (!d || d.published_at || d.closed) return { latest: d?.revision ?? 0, draft: null };
  const stops = await stopRows(c, tenant, route, d.revision);
  // A draft whose stops are exactly the published ones has nothing left to publish.
  if (published && sameStops(stops, await stopRows(c, tenant, route, published))) return { latest: d.revision, draft: null };
  return { latest: d.revision, draft: { revision: d.revision, stops } };
}

async function lockRoute(c: PoolClient, s: Scope, route: string) {
  const { rows: [r] } = await c.query<{ published_revision: number | null; active: boolean; code: string; label: string }>(
    "SELECT published_revision,active,code,label FROM transport_route WHERE institution_id=$1 AND id=$2 FOR UPDATE", [s.institution, route]);
  if (!r?.active) throw unavailable();
  return r;
}

/** Writes one draft revision. The caller holds the transport office membership and the route lock. */
async function writeDraft(c: PoolClient, s: Scope, route: string, stops: DraftStop[]) {
  const problem = stopListProblem(stops);
  if (problem) fail(problem);
  const tenant = s.institution;
  const { rows: [{ lowest }] } = await c.query<{ lowest: number | null }>(
    "SELECT min(revision) AS lowest FROM transport_route_revision WHERE institution_id=$1 AND route_id=$2 AND revision>=$3", [tenant, route, draftFloor]);
  const revision = (lowest ?? draftTop + 1) - 1;
  if (revision < draftFloor) fail("This route has too many saved drafts. Publish it with the stop list form instead.");
  const ids = stops.flatMap(x => x.id ? [x.id] : []);
  if (new Set(ids).size !== ids.length) throw unavailable();
  if (ids.length && (await c.query("SELECT 1 FROM transport_stop WHERE institution_id=$1 AND route_id=$2 AND id=ANY($3::uuid[])",
    [tenant, route, ids])).rowCount !== ids.length) throw unavailable();
  await c.query("INSERT INTO transport_route_revision(institution_id,route_id,revision,published_at) VALUES($1,$2,$3,NULL)", [tenant, route, revision]);
  for (const [n, stop] of stops.entries()) {
    const id = stop.id ?? (await c.query<{ id: string }>("INSERT INTO transport_stop(institution_id,route_id) VALUES($1,$2) RETURNING id", [tenant, route])).rows[0].id;
    await c.query(`INSERT INTO transport_route_stop(institution_id,route_id,revision,stop_id,stop_order,label,lat,lon,arrival_offset_min)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [tenant, route, revision, id, n + 1, stop.label.trim(), stop.lat, stop.lon, stop.offset]);
  }
  await audit(c, s, route, "transport.route_draft_saved", revision);
  return revision;
}

/** Saves the map editor's stop list as a new draft. `after` is the draft the editor opened (0 for none), so a newer draft
 * saved from another window is never silently replaced. */
export function saveRouteDraft(s: Scope, raw: unknown) {
  const i = saveInput.parse(raw);
  return transaction(async c => {
    await holdTransportMember(c, s, "transport");
    const r = await lockRoute(c, s, i.route);
    const { latest } = await pendingDraft(c, s.institution, i.route, r.published_revision);
    if (latest !== i.after) fail("This route was changed in another window. Reload the editor to see the newest stops.");
    return writeDraft(c, s, i.route, i.stops);
  });
}

/** Publishes a route's waiting draft through the existing "Save ordered stop list" step, all in one transaction. */
export function publishRouteDraft(s: Scope, raw: unknown) {
  const i = draftInput.parse(raw);
  return transaction(async c => {
    await holdTransportMember(c, s, "transport");
    await lockRoutes(c, s.institution, [i.route]);
    const r = await lockRoute(c, s, i.route);
    const { draft } = await pendingDraft(c, s.institution, i.route, r.published_revision);
    if (!draft || draft.revision !== i.draft) return fail("This draft is no longer the newest one for the route. Reload the page.");
    const live = r.published_revision ? new Set((await stopRows(c, s.institution, i.route, r.published_revision)).map(x => x.id)) : new Set<string>();
    const stops = draft.stops.map(x => ({ ...(live.has(x.id) ? { id: x.id } : {}), label: x.label, lat: x.lat, lon: x.lon, offset: x.offset }));
    await joinTransaction(c, () => changeTransportCatalog(s, { operation: "publish-stops", route: i.route, expected: r.published_revision ?? 0, stops }));
    await audit(c, s, i.route, "transport.route_draft_published", i.draft);
    return i.route;
  });
}

/** Sets a waiting draft aside. Nothing is deleted; the published stops are unchanged. */
export function discardRouteDraft(s: Scope, raw: unknown) {
  const i = draftInput.parse(raw);
  return transaction(async c => {
    await holdTransportMember(c, s, "transport");
    const r = await lockRoute(c, s, i.route);
    const { draft } = await pendingDraft(c, s.institution, i.route, r.published_revision);
    if (!draft || draft.revision !== i.draft) return fail("This draft is no longer the newest one for the route. Reload the page.");
    await audit(c, s, i.route, "transport.route_draft_discarded", i.draft);
    return i.route;
  });
}

export type RouteDraft = { revision: number; stops: (DraftStop & { id: string })[] };
/** Waiting drafts and the newest draft number of the office's active routes. Transport office only. */
export async function routeDrafts(s: Scope) {
  const out = new Map<string, { latest: number; draft: RouteDraft | null }>();
  if (s.role !== "transport") return out;
  // One read for every route's newest draft number; stops are read only for routes whose draft may still be waiting.
  const { rows } = await db.query<{ id: string; published_revision: number | null; latest: number | null; open: boolean }>(`
    SELECT r.id,r.published_revision,d.revision AS latest,
      (d.published_at IS NULL AND NOT EXISTS (SELECT 1 FROM audit_event e WHERE e.institution_id=r.institution_id AND e.entity_id=r.id
        AND e.revision=d.revision AND e.action IN ('transport.route_draft_published','transport.route_draft_discarded'))) AS open
    FROM transport_route r LEFT JOIN LATERAL (SELECT v.revision,v.published_at FROM transport_route_revision v
      WHERE v.institution_id=r.institution_id AND v.route_id=r.id AND v.revision>=$3 ORDER BY v.revision LIMIT 1) d ON true
    WHERE r.institution_id=$1 AND r.active AND EXISTS (${transportMemberSql("$2", "'transport'")}) ORDER BY r.code,r.direction,r.id LIMIT 100`,
    [s.institution, s.account, draftFloor]);
  for (const r of rows) out.set(r.id, r.latest && r.open ? await pendingDraft(db, s.institution, r.id, r.published_revision) : { latest: r.latest ?? 0, draft: null });
  return out;
}

export type SetupStatus = {
  live: boolean;
  routes: number; published: number; drafts: number;
  schedules: number; scheduledRoutes: number;
  vehicles: number;
  drivers: number; phoneBuses: number; scheduledBuses: number;
  trips: number; expectedTrips: number; coveredTrips: number;
  boardingBuses: number;
};
/** Real counts for the "Get buses running" checklist. Transport office only; null for anyone else. */
export async function routeSetupStatus(s: Scope): Promise<SetupStatus | null> {
  if (s.role !== "transport") return null;
  const { rows: [row] } = await db.query<Omit<SetupStatus, "live">>(`
    WITH routes AS (SELECT * FROM transport_route r WHERE r.institution_id=$1 AND r.active),
    vehicles AS (SELECT * FROM transport_vehicle v WHERE v.institution_id=$1 AND v.active),
    schedules AS (SELECT x.* FROM transport_schedule x JOIN routes r ON r.id=x.route_id AND r.published_revision=x.revision
      JOIN vehicles v ON v.id=x.vehicle_id WHERE x.institution_id=$1 AND x.active),
    week AS (SELECT x.service_id,d.day FROM schedules x
      CROSS JOIN LATERAL (SELECT ((clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date+n) AS day FROM generate_series(0,6) n) d
      WHERE x.weekday=EXTRACT(ISODOW FROM d.day) AND (d.day+x.departure) AT TIME ZONE 'Asia/Kolkata'>clock_timestamp())
    SELECT (SELECT count(*) FROM routes)::int AS routes,
      (SELECT count(*) FROM routes WHERE published_revision IS NOT NULL)::int AS published,
      (SELECT count(*) FROM routes r WHERE EXISTS (SELECT 1 FROM transport_route_revision v WHERE v.institution_id=$1 AND v.route_id=r.id
        AND v.revision>=$3 AND v.published_at IS NULL AND v.revision=(SELECT min(w.revision) FROM transport_route_revision w
          WHERE w.institution_id=$1 AND w.route_id=r.id AND w.revision>=$3)
        AND NOT EXISTS (SELECT 1 FROM audit_event e WHERE e.institution_id=$1 AND e.entity_id=r.id AND e.revision=v.revision
          AND e.action IN ('transport.route_draft_published','transport.route_draft_discarded'))))::int AS drafts,
      (SELECT count(*) FROM schedules)::int AS schedules,
      (SELECT count(DISTINCT route_id) FROM schedules)::int AS "scheduledRoutes",
      (SELECT count(*) FROM vehicles)::int AS vehicles,
      (SELECT count(DISTINCT m.account_id) FROM membership m WHERE m.institution_id=$1 AND m.role='driver' AND m.ended_at IS NULL)::int AS drivers,
      (SELECT count(DISTINCT p.vehicle_id) FROM transport_driver_phone p JOIN vehicles v ON v.id=p.vehicle_id
        WHERE p.institution_id=$1 AND p.revoked_at IS NULL AND EXISTS (${transportMemberSql("p.primary_driver", "'driver'")}))::int AS "phoneBuses",
      (SELECT count(DISTINCT vehicle_id) FROM schedules)::int AS "scheduledBuses",
      (SELECT count(*) FROM transport_trip t WHERE t.institution_id=$1 AND t.state<>'cancelled'
        AND t.service_on BETWEEN (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AND (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date+6)::int AS trips,
      (SELECT count(*) FROM week)::int AS "expectedTrips",
      (SELECT count(*) FROM week w WHERE EXISTS (SELECT 1 FROM transport_trip t JOIN transport_schedule o ON (o.institution_id,o.id)=(t.institution_id,t.schedule_id)
        WHERE t.institution_id=$1 AND t.service_on=w.day AND o.service_id=w.service_id))::int AS "coveredTrips",
      (SELECT count(*) FROM vehicles v WHERE EXISTS (SELECT 1 FROM transport_boarding_device b WHERE b.institution_id=$1 AND b.vehicle_id=v.id
        AND b.revoked_at IS NULL) OR EXISTS (SELECT 1 FROM transport_sticker k WHERE k.institution_id=$1 AND k.vehicle_id=v.id))::int AS "boardingBuses"
    WHERE EXISTS (${transportMemberSql("$2", "'transport'")})`, [s.institution, s.account, draftFloor]);
  return row ? { ...row, live: process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true" } : null;
}

export type SetupStep = { key: string; title: string; done: boolean; count: string; next: string };
/** The seven steps in the order the office does them, each with its real count and what is left. */
export function setupSteps(x: SetupStatus): SetupStep[] {
  const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  return [
    { key: "routes", title: "Add your bus routes", done: x.routes > 0, count: plural(x.routes, "route"),
      next: x.routes ? "Add another route or import a sheet of routes." : "Add each route with its code and name, or import them all from a spreadsheet." },
    { key: "stops", title: "Place each route’s stops", done: x.routes > 0 && x.published === x.routes, count: x.routes ? `${x.published} of ${plural(x.routes, "route")} published` : "No routes yet",
      next: x.drafts ? `${plural(x.drafts, "draft")} waiting to be published.` : x.routes && x.published < x.routes ? "Put the stops in order on the map, then publish them." : "Stops are published for every route." },
    { key: "vehicles", title: "Add your buses", done: x.vehicles > 0, count: plural(x.vehicles, "bus", "buses"),
      next: x.vehicles ? "Add another bus if the fleet grows." : "Add each bus with its seats and permitted riders." },
    { key: "schedules", title: "Set the weekly timetable", done: x.published > 0 && x.scheduledRoutes === x.published,
      count: x.published ? `${x.scheduledRoutes} of ${plural(x.published, "published route")} timetabled · ${plural(x.schedules, "weekly service")}` : "No published routes yet",
      next: x.published ? "Give each published route a bus, a day and a departure time." : "Publish a route’s stops first." },
    { key: "drivers", title: "Set up drivers and bus phones", done: x.drivers > 0 && x.scheduledBuses > 0 && x.phoneBuses >= x.scheduledBuses,
      count: `${plural(x.drivers, "driver")}${x.scheduledBuses ? ` · ${x.phoneBuses} of ${plural(x.scheduledBuses, "timetabled bus", "timetabled buses")} with a driver phone` : ""}`,
      next: x.drivers ? "Give every timetabled bus a NEXUS Driver phone with its main driver." : "A college admin adds drivers first (Admin, Add transport office staff or a bus driver)." },
    { key: "trips", title: "Create trips for the next 7 days", done: x.expectedTrips > 0 && x.coveredTrips >= x.expectedTrips,
      count: x.expectedTrips ? `${x.coveredTrips} of ${plural(x.expectedTrips, "trip")} due this week created` : `No trips due yet · ${plural(x.trips, "trip")} in the next 7 days`,
      next: !x.live ? "Live operation is off on this server, so live trips can’t be created yet." : x.expectedTrips ? "Create the week’s trips in one step." : "Set a weekly timetable first." },
    { key: "boarding", title: "Set up boarding screens", done: x.vehicles > 0 && x.boardingBuses >= x.vehicles, count: x.vehicles ? `${x.boardingBuses} of ${plural(x.vehicles, "bus", "buses")} ready` : "No buses yet",
      next: x.vehicles ? "Give each bus a boarding screen credential or a printed sticker." : "Add a bus first." },
  ];
}

// ---------- Spreadsheet import ----------

export type RouteImportPreview = RouteSheet & { token?: string; plan: { code: string; name: string; direction: string; first: string; stops: number; existing: string | null; replaces: boolean }[] };
const importDigest = (s: Scope, until: number, sheet: RouteSheet, plan: RouteImportPreview["plan"]) => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) return fail("Route import is unavailable until the server signing key is configured.");
  return createHmac("sha256", secret).update(JSON.stringify(["transport-route-import-v1", s.institution, s.account, until,
    sheet.routes.map(r => [r.code, r.name, r.direction, r.stops]), plan])).digest("hex");
};

async function importPlan(c: PoolClient, s: Scope, sheet: RouteSheet) {
  const plan: RouteImportPreview["plan"] = [];
  for (const r of sheet.routes) {
    const { rows: [found] } = await c.query<{ id: string; active: boolean; published_revision: number | null }>(
      "SELECT id,active,published_revision FROM transport_route WHERE institution_id=$1 AND code=$2 AND direction=$3", [s.institution, r.code, r.direction]);
    if (found && !found.active) {
      for (const row of sheet.rows) if (r.rows.includes(row.row)) row.errors.push(`Route ${r.code} was retired. Use a new route code.`);
      continue;
    }
    const waiting = found ? (await pendingDraft(c, s.institution, found.id, found.published_revision)).draft : null;
    plan.push({ code: r.code, name: r.name, direction: r.direction, first: r.first, stops: r.stops.length, existing: found?.id ?? null, replaces: Boolean(waiting) });
  }
  return plan;
}

/** Preview (confirmation null) or save a route sheet. Saving creates missing routes with the existing "create-route" step
 * and saves every route's stops as a draft; nothing is published and no rider sees anything until the office publishes. */
export async function importRouteSheet(s: Scope, raw: unknown, confirmation: unknown = null): Promise<RouteImportPreview | { routes: number; created: number; stops: number }> {
  const sheet = parseRouteSheet(z.string().max(80_000).parse(raw));
  return transaction(async c => {
    await holdTransportMember(c, s, "transport");
    const plan = sheet.problems.length ? [] : await importPlan(c, s, sheet);
    if (confirmation === null) {
      if (sheetErrorCount(sheet) || !sheet.routes.length) return { ...sheet, plan };
      const until = Date.now() + 15 * 60_000;
      return { ...sheet, plan, token: `${until}.${importDigest(s, until, sheet, plan)}` };
    }
    if (sheetErrorCount(sheet) || !sheet.routes.length) fail("Fix the rows marked in the preview, then preview again.");
    const token = z.string().regex(/^\d{13}\.[a-f0-9]{64}$/).parse(confirmation);
    const [time, proof] = token.split(".");
    if (Number(time) <= Date.now() || !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(importDigest(s, Number(time), sheet, plan), "hex")))
      fail("The preview expired or the sheet or routes changed. Preview the sheet again.");
    let created = 0, stops = 0;
    for (const [n, r] of sheet.routes.entries()) {
      const route = plan[n].existing ?? String(await joinTransaction(c, () =>
        changeTransportCatalog(s, { operation: "create-route", code: r.code, title: r.name, direction: r.direction })));
      if (!plan[n].existing) created++;
      await lockRoute(c, s, route);
      await writeDraft(c, s, route, r.stops);
      stops += r.stops.length;
    }
    return { routes: sheet.routes.length, created, stops };
  });
}
