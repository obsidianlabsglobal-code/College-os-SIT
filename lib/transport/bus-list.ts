import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "../assignments";
import { db, transaction } from "../db";
import type { GuardianActor } from "../guardian";
import type { Scope } from "../scope";
import { notSuspendedSql } from "../suspension-sql";
import { transportMemberSql } from "./catalog";
import { holdTransportAccess } from "./guardian-map";
import { nameKey, parseBusSheet, pickLinks, sheetTimeText, stopKey, timeMinutes, type BusSheet, type OddRow } from "./bus-list-sheet";

// Bus list (db/999_zzzzzzzz_bus_list.sql): the college's own sheet of buses, riders and pickup times, with no map positions.
// - The office (admin or transport role) imports the sheet (preview, then confirm), sets each bus's number plate and,
//   once a route's stops are on the map, the published route it runs as, and sees every change riders make.
// - A student or teacher sees their own bus, their stop and the stop list with rider COUNTS only (never other riders'
//   names), and can change their bus and stop; every change is logged for the office.
// - A guardian with a live transport grant sees their linked student's bus the same way.
// Live data joins only where a link exists: a bus with a route_id and the rider's active trip on that route.

const unavailable = () => new WorkflowError("The bus list is unavailable for this workspace.");
const fail = (message: string): never => { throw new WorkflowError(message); };
const officeWrite = ["admin", "transport"] as const;
const officeRead = ["admin", "transport", "principal"] as const;
export const canManageBusList = (s: Scope) => (officeWrite as readonly string[]).includes(s.role);
export const canSeeBusList = (s: Scope) => (officeRead as readonly string[]).includes(s.role);
const riderRoles = ["student", "faculty"] as const;

async function holdMember(c: PoolClient, s: Scope, roles: readonly string[]) {
  if (!roles.includes(s.role) || !(await c.query(`${transportMemberSql("$2", "$3")} FOR SHARE`, [s.institution, s.account, s.role])).rowCount) throw unavailable();
}
async function isMember(s: Scope, roles: readonly string[]) {
  return roles.includes(s.role) && Boolean((await db.query(transportMemberSql("$2", "$3"), [s.institution, s.account, s.role])).rowCount);
}

export type BusStopView = { id: string; label: string; time: number | null; riders: number };
export type BusView = { id: string; code: string; area: string; plate: string | null; driverName: string | null; driverPhone: string | null;
  inchargeName: string | null; inchargePhone: string | null; routeId: string | null; stops: BusStopView[] };
type BusRow = { id: string; code: string; area: string; plate: string | null; driver_name: string | null; driver_phone: string | null;
  incharge_name: string | null; incharge_phone: string | null; route_id: string | null };
const busColumns = "b.id,b.code,b.area,b.plate,b.driver_name,b.driver_phone,b.incharge_name,b.incharge_phone,b.route_id";

async function stopsOf(c: Pick<PoolClient, "query">, institution: string, buses: string[]) {
  const { rows } = await c.query<{ bus_id: string; id: string; label: string; time: string | null; riders: number }>(`
    SELECT s.bus_id,s.id,s.label,to_char(s.pickup_time,'HH24:MI') AS time,
      (SELECT count(*)::int FROM transport_bus_rider r WHERE (r.institution_id,r.bus_id,r.stop_id)=(s.institution_id,s.bus_id,s.id) AND r.active) AS riders
    FROM transport_bus_stop s WHERE s.institution_id=$1 AND s.bus_id=ANY($2::uuid[]) AND s.stop_order IS NOT NULL
    ORDER BY s.bus_id,s.stop_order`, [institution, buses]);
  const out = new Map<string, BusStopView[]>();
  for (const r of rows) out.set(r.bus_id, [...(out.get(r.bus_id) ?? []), { id: r.id, label: r.label, time: timeMinutes(r.time), riders: r.riders }]);
  return out;
}
const view = (b: BusRow, stops: Map<string, BusStopView[]>): BusView => ({ id: b.id, code: b.code, area: b.area, plate: b.plate,
  driverName: b.driver_name, driverPhone: b.driver_phone, inchargeName: b.incharge_name, inchargePhone: b.incharge_phone,
  routeId: b.route_id, stops: stops.get(b.id) ?? [] });

/** The rider's active trip on the published route this bus runs as, when the office has linked one. Students only. */
async function liveTripOf(c: Pick<PoolClient, "query">, institution: string, student: string, route: string | null) {
  if (!route) return null;
  const { rows: [t] } = await c.query<{ id: string }>(`SELECT t.id FROM transport_trip t
    JOIN transport_trip_rider p ON (p.institution_id,p.trip_id)=(t.institution_id,t.id) AND p.student_id=$3 AND p.released_at IS NULL
    WHERE t.institution_id=$1 AND t.route_id=$2 AND t.state='active' AND t.started_at IS NOT NULL AND t.ended_at IS NULL
      AND (t.mode='simulated' OR $4::boolean) ORDER BY t.started_at DESC LIMIT 1`,
  [institution, route, student, process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true"]);
  return t?.id ?? null;
}

export type MyBus = { bus: BusView; stop: string | null; liveTrip: string | null };
async function busOfAccount(c: Pick<PoolClient, "query">, institution: string, account: string, student: boolean): Promise<MyBus | null> {
  const { rows: [b] } = await c.query<BusRow & { stop_id: string | null }>(`SELECT ${busColumns},r.stop_id FROM transport_bus_rider r
    JOIN transport_bus b ON (b.institution_id,b.id)=(r.institution_id,r.bus_id)
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.active LIMIT 1`, [institution, account]);
  if (!b) return null;
  const stops = await stopsOf(c, institution, [b.id]);
  return { bus: view(b, stops), stop: b.stop_id, liveTrip: student ? await liveTripOf(c, institution, account, b.route_id) : null };
}

/** The signed-in student's or teacher's own bus, or null when they are not on a bus list. */
export async function myBus(s: Scope): Promise<MyBus | null> {
  if (!(await isMember(s, riderRoles))) return null;
  return busOfAccount(db, s.institution, s.account, s.role === "student");
}

export type BusChoice = { id: string; code: string; area: string; stops: { id: string; label: string; time: number | null }[] };
/** Every bus with its pickup points, for the "Change bus or stop" form. No riders. */
export async function busChoices(s: Scope): Promise<BusChoice[]> {
  if (!(await isMember(s, riderRoles))) return [];
  const { rows } = await db.query<{ id: string; code: string; area: string }>(
    "SELECT id,code,area FROM transport_bus WHERE institution_id=$1 ORDER BY sort,code LIMIT 60", [s.institution]);
  const stops = await stopsOf(db, s.institution, rows.map(r => r.id));
  return rows.map(r => ({ ...r, stops: (stops.get(r.id) ?? []).map(({ id, label, time }) => ({ id, label, time })) })).filter(b => b.stops.length);
}

/** A guardian's linked student's bus (transport grant required, audited). Null when the student is on no bus list. */
export function guardianBus(actor: GuardianActor, link: unknown): Promise<MyBus | null> {
  return transaction(async c => {
    const access = await holdTransportAccess(c, actor, link, "guardian.used.transport.bus");
    return busOfAccount(c, access.institution_id, access.student_id, true);
  });
}

export type OfficeRider = { id: string; name: string; year: string | null; kind: "student" | "faculty"; stop: string | null;
  linked: boolean; source: "sheet" | "self"; note: string | null; listNo: number | null };
export type OfficeBus = BusView & { notes: string[]; riders: OfficeRider[]; linked: number; waiting: number; route: string | null };
export type OfficeChange = { id: string; who: string; from: string | null; to: string; at: Date; seen: boolean };
export type OfficeBusList = { buses: OfficeBus[]; changes: OfficeChange[]; unseen: number; routes: { id: string; label: string }[]; write: boolean };

/** Everything the transport office sees: buses, stops, riders, import notes and riders' changes. Admin, transport (and
 * principal, read-only). Null for anyone else. */
export async function officeBusList(s: Scope): Promise<OfficeBusList | null> {
  if (!(await isMember(s, officeRead))) return null;
  const { rows: buses } = await db.query<BusRow & { import_notes: string[]; route: string | null }>(`SELECT ${busColumns},b.import_notes,
      CASE WHEN tr.id IS NULL THEN NULL ELSE tr.code||' · '||tr.label END AS route
    FROM transport_bus b LEFT JOIN transport_route tr ON (tr.institution_id,tr.id)=(b.institution_id,b.route_id)
    WHERE b.institution_id=$1 ORDER BY b.sort,b.code LIMIT 60`, [s.institution]);
  const ids = buses.map(b => b.id);
  const [stops, riders, changes, routes] = await Promise.all([
    stopsOf(db, s.institution, ids),
    db.query<{ bus_id: string; id: string; name: string; year: string | null; kind: "student" | "faculty"; stop: string | null;
      linked: boolean; source: "sheet" | "self"; note: string | null; list_no: number | null }>(`
      SELECT r.bus_id,r.id,r.name,r.year,r.kind,st.label AS stop,r.account_id IS NOT NULL AS linked,r.source,r.note,r.list_no
      FROM transport_bus_rider r LEFT JOIN transport_bus_stop st ON (st.institution_id,st.id)=(r.institution_id,r.stop_id)
      WHERE r.institution_id=$1 AND r.active AND r.bus_id=ANY($2::uuid[])
      ORDER BY r.bus_id,st.stop_order NULLS LAST,r.list_no NULLS LAST,r.created_at`, [s.institution, ids]),
    db.query<{ id: string; who: string; from_bus: string | null; from_stop: string | null; to_bus: string; to_stop: string | null; at: Date; seen: boolean }>(`
      SELECT c.id,u.name AS who,fb.code AS from_bus,fs.label AS from_stop,tb.code AS to_bus,ts.label AS to_stop,c.changed_at AS at,c.seen_at IS NOT NULL AS seen
      FROM transport_bus_change c JOIN "user" u ON u.id=c.account_id
      JOIN transport_bus tb ON (tb.institution_id,tb.id)=(c.institution_id,c.to_bus)
      LEFT JOIN transport_bus fb ON (fb.institution_id,fb.id)=(c.institution_id,c.from_bus)
      LEFT JOIN transport_bus_stop fs ON (fs.institution_id,fs.id)=(c.institution_id,c.from_stop)
      LEFT JOIN transport_bus_stop ts ON (ts.institution_id,ts.id)=(c.institution_id,c.to_stop)
      WHERE c.institution_id=$1 ORDER BY c.seen_at IS NOT NULL,c.changed_at DESC LIMIT 100`, [s.institution]),
    db.query<{ id: string; label: string }>(`SELECT id,code||' · '||label||CASE WHEN direction='outbound' THEN ' (from campus)' ELSE '' END AS label
      FROM transport_route WHERE institution_id=$1 AND active AND published_revision IS NOT NULL ORDER BY code,direction LIMIT 100`, [s.institution]),
  ]);
  const byBus = new Map<string, OfficeRider[]>();
  for (const r of riders.rows) byBus.set(r.bus_id, [...(byBus.get(r.bus_id) ?? []), { id: r.id, name: r.name, year: r.year, kind: r.kind, stop: r.stop,
    linked: r.linked, source: r.source, note: r.note, listNo: r.list_no }]);
  const place = (bus: string | null, stop: string | null) => bus ? `${bus}${stop ? ` · ${stop}` : ""}` : null;
  const { rows: [{ unseen }] } = await db.query<{ unseen: number }>(
    "SELECT count(*)::int AS unseen FROM transport_bus_change WHERE institution_id=$1 AND seen_at IS NULL", [s.institution]);
  return {
    buses: buses.map(b => {
      const list = byBus.get(b.id) ?? [];
      return { ...view(b, stops), notes: b.import_notes, riders: list, route: b.route,
        linked: list.filter(r => r.linked).length, waiting: list.filter(r => !r.linked).length };
    }),
    changes: changes.rows.map(c => ({ id: c.id, who: c.who, from: place(c.from_bus, c.from_stop), to: place(c.to_bus, c.to_stop)!, at: c.at, seen: c.seen })),
    unseen, routes: routes.rows, write: canManageBusList(s),
  };
}

// ---------- Import ----------

export type BusImportPreview = { problems: string[]; rows: number; duplicates: number; odd: OddRow[]; token?: string;
  buses: { code: string; area: string; driver: boolean; stops: number; riders: number; faculty: number; links: number; existing: boolean; first: string | null }[] };
export type BusImportResult = { buses: number; created: number; stops: number; riders: number; linked: number };

const busKeySql = "lower(regexp_replace(b.code,'\\s+','','g'))";
const importDigest = (s: Scope, until: number, text: string) => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) return fail("The bus list import is unavailable until the server signing key is configured.");
  return createHmac("sha256", secret).update(JSON.stringify(["transport-bus-list-import-v1", s.institution, s.account, until,
    createHash("sha256").update(text).digest("hex")])).digest("hex");
};
const studentAccounts = (c: Pick<PoolClient, "query">, institution: string) => c.query<{ id: string; name: string }>(`
  SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
  WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")}`, [institution]).then(r => r.rows);
const existingBuses = (c: Pick<PoolClient, "query">, institution: string, keys: string[], lock = false) => c.query<{ id: string; key: string }>(
  `SELECT b.id,${busKeySql} AS key FROM transport_bus b WHERE b.institution_id=$1 AND ${busKeySql}=ANY($2::text[])${lock ? " FOR UPDATE" : ""}`,
  [institution, keys]).then(r => new Map(r.rows.map(x => [x.key, x.id])));

function previewOf(sheet: BusSheet, existing: Map<string, string>, links: Map<string, string>): BusImportPreview {
  return { problems: sheet.problems, rows: sheet.rows, duplicates: sheet.duplicates, odd: sheet.odd,
    buses: sheet.buses.map((b, bi) => ({ code: b.code, area: b.area, driver: Boolean(b.driverName), stops: b.stops.length, riders: b.riders.length,
      faculty: b.riders.filter(r => r.kind === "faculty").length, links: b.riders.filter((_, ri) => links.has(`${bi}:${ri}`)).length,
      existing: existing.has(b.key), first: sheetTimeText(b.stops.find(x => x.time !== null)?.time ?? null) })) };
}

/** Preview (token null) or save a bus list. Saving replaces each listed bus's pickup points and sheet riders (riders who
 * chose a bus themselves stay, on the point with the same name, or with no point when it is gone). One transaction. */
export async function importBusSheet(s: Scope, raw: unknown, token: unknown = null): Promise<BusImportPreview | BusImportResult> {
  const text = z.string().max(250_000).parse(raw);
  const sheet = parseBusSheet(text);
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    if (sheet.problems.length || !sheet.buses.length) return previewOf(sheet, new Map(), new Map());
    const students = await studentAccounts(c, s.institution);
    const links = pickLinks(sheet, students);
    if (token === null) {
      const existing = await existingBuses(c, s.institution, sheet.buses.map(b => b.key));
      const until = Date.now() + 15 * 60_000;
      return { ...previewOf(sheet, existing, links), token: `${until}.${importDigest(s, until, text)}` };
    }
    const checked = z.string().regex(/^\d{13}\.[a-f0-9]{64}$/).safeParse(token);
    if (!checked.success) return fail("Preview the sheet again before saving.");
    const [time, proof] = checked.data.split(".");
    if (Number(time) <= Date.now() || !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(importDigest(s, Number(time), text), "hex")))
      return fail("The preview expired or the sheet changed. Preview the sheet again.");
    const existing = await existingBuses(c, s.institution, sheet.buses.map(b => b.key), true);
    const result: BusImportResult = { buses: 0, created: 0, stops: 0, riders: 0, linked: 0 };
    for (const [bi, b] of sheet.buses.entries()) {
      const values = [b.area, b.driverName, b.driverPhone, b.inchargeName, b.inchargePhone, bi, b.notes];
      let bus = existing.get(b.key);
      if (bus) await c.query(`UPDATE transport_bus SET area=$3,driver_name=$4,driver_phone=$5,incharge_name=$6,incharge_phone=$7,sort=$8,import_notes=$9
        WHERE institution_id=$1 AND id=$2`, [s.institution, bus, ...values]);
      else {
        bus = (await c.query<{ id: string }>(`INSERT INTO transport_bus(institution_id,code,area,driver_name,driver_phone,incharge_name,incharge_phone,sort,import_notes)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [s.institution, b.code, ...values])).rows[0].id;
        result.created++;
      }
      // Pickup points: keep a point whose name matches (riders who chose it keep it), retire the rest.
      const { rows: old } = await c.query<{ id: string; label: string }>(
        "SELECT id,label FROM transport_bus_stop WHERE institution_id=$1 AND bus_id=$2 ORDER BY stop_order NULLS LAST FOR UPDATE", [s.institution, bus]);
      await c.query("UPDATE transport_bus_stop SET stop_order=NULL WHERE institution_id=$1 AND bus_id=$2 AND stop_order IS NOT NULL", [s.institution, bus]);
      const used = new Set<string>(), stopIds: string[] = [];
      for (const [i, stop] of b.stops.entries()) {
        const match = old.find(o => !used.has(o.id) && stopKey(o.label) === stop.key);
        const time = sheetTimeText(stop.time);
        if (match) {
          used.add(match.id);
          await c.query("UPDATE transport_bus_stop SET stop_order=$3,label=$4,pickup_time=$5 WHERE institution_id=$1 AND id=$2",
            [s.institution, match.id, i + 1, stop.label, time]);
          stopIds.push(match.id);
        } else stopIds.push((await c.query<{ id: string }>(`INSERT INTO transport_bus_stop(institution_id,bus_id,stop_order,label,pickup_time)
          VALUES($1,$2,$3,$4,$5) RETURNING id`, [s.institution, bus, i + 1, stop.label, time])).rows[0].id);
      }
      // Sheet riders are replaced; riders who chose this bus themselves stay (without a point if theirs is gone).
      await c.query("UPDATE transport_bus_rider SET active=false WHERE institution_id=$1 AND bus_id=$2 AND source='sheet' AND active", [s.institution, bus]);
      await c.query(`UPDATE transport_bus_rider r SET stop_id=NULL WHERE r.institution_id=$1 AND r.bus_id=$2 AND r.active AND r.stop_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM transport_bus_stop x WHERE (x.institution_id,x.id)=(r.institution_id,r.stop_id) AND x.stop_order IS NOT NULL)`, [s.institution, bus]);
      const wanted = b.riders.map((_, ri) => links.get(`${bi}:${ri}`) ?? null);
      const taken = new Set((await c.query<{ account_id: string }>(
        "SELECT account_id FROM transport_bus_rider WHERE institution_id=$1 AND active AND account_id=ANY($2::text[])",
        [s.institution, wanted.filter(Boolean)])).rows.map(r => r.account_id));
      const accounts = wanted.map(a => (a && !taken.has(a) ? a : null));
      const notes = b.riders.map((r, ri) => r.email ? "Listed with an email address in place of a name."
        : wanted[ri] && taken.has(wanted[ri]!) ? "Already chose a bus or stop in the app." : null);
      await c.query(`INSERT INTO transport_bus_rider(institution_id,bus_id,stop_id,list_no,name,year,kind,account_id,source,note)
        SELECT $1,$2,x.stop,x.list_no,x.name,x.year,x.kind,x.account,'sheet',x.note
        FROM unnest($3::uuid[],$4::smallint[],$5::text[],$6::text[],$7::text[],$8::text[],$9::text[]) AS x(stop,list_no,name,year,kind,account,note)`,
      [s.institution, bus, b.riders.map(r => (r.stop === null ? null : stopIds[r.stop])), b.riders.map(r => r.listNo), b.riders.map(r => r.name),
        b.riders.map(r => r.year), b.riders.map(r => r.kind), accounts, notes]);
      await audit(c, s, bus, "transport.bus_list_imported");
      result.buses++; result.stops += b.stops.length; result.riders += b.riders.length; result.linked += accounts.filter(Boolean).length;
    }
    return result;
  });
}

// ---------- Office and rider changes ----------

const plateInput = z.object({ bus: z.uuid(), plate: z.string().max(40), route: z.union([z.literal(""), z.uuid()]) });
/** Number plate (office fills it in) and the published route this bus runs as, for live times. Admin or transport. */
export async function setBusDetails(s: Scope, raw: unknown) {
  const i = plateInput.parse(raw);
  const plate = i.plate.toUpperCase().replace(/[^A-Z0-9 -]+/g, " ").replace(/\s+/g, " ").trim() || null;
  if (plate && !/^[A-Z0-9][A-Z0-9 -]{1,18}[A-Z0-9]$/.test(plate)) fail("Type the number plate as it is painted, for example KA 09 AB 1234.");
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    if (i.route && !(await c.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND id=$2 AND active AND published_revision IS NOT NULL",
      [s.institution, i.route])).rowCount) fail("Choose a published route.");
    const { rowCount } = await c.query("UPDATE transport_bus SET plate=$3,route_id=$4 WHERE institution_id=$1 AND id=$2",
      [s.institution, i.bus, plate, i.route || null]);
    if (!rowCount) throw unavailable();
    await audit(c, s, i.bus, "transport.bus_details_changed");
  });
}

const choiceInput = z.object({ bus: z.uuid(), stop: z.uuid() });
/** A student or teacher moves to another bus or stop. Their linked row moves; with none, an unlinked sheet row with their
 * own name on that bus is claimed, or a new row of their own is added. Every change is logged for the office. */
export async function changeMyBus(s: Scope, raw: unknown) {
  const i = choiceInput.parse(raw);
  return transaction(async c => {
    await holdMember(c, s, riderRoles);
    if (!(await c.query("SELECT 1 FROM transport_bus_stop WHERE institution_id=$1 AND id=$2 AND bus_id=$3 AND stop_order IS NOT NULL FOR SHARE",
      [s.institution, i.stop, i.bus])).rowCount) fail("Choose a bus and one of its stops.");
    const { rows: [current] } = await c.query<{ id: string; bus_id: string; stop_id: string | null }>(
      "SELECT id,bus_id,stop_id FROM transport_bus_rider WHERE institution_id=$1 AND account_id=$2 AND active FOR UPDATE", [s.institution, s.account]);
    if (current && current.bus_id === i.bus && current.stop_id === i.stop) fail("That is already your bus and stop.");
    const kind = s.role === "faculty" ? "faculty" : "student";
    let rider = current?.id;
    if (current) await c.query("UPDATE transport_bus_rider SET bus_id=$3,stop_id=$4,source='self' WHERE institution_id=$1 AND id=$2",
      [s.institution, current.id, i.bus, i.stop]);
    else {
      const { rows: [{ name }] } = await c.query<{ name: string }>('SELECT name FROM "user" WHERE id=$1', [s.account]);
      const { rows: listed } = await c.query<{ id: string; name: string }>(`SELECT id,name FROM transport_bus_rider WHERE institution_id=$1 AND bus_id=$2
        AND active AND account_id IS NULL AND kind=$3 FOR UPDATE`, [s.institution, i.bus, kind]);
      const mine = listed.filter(r => nameKey(r.name) === nameKey(name) && nameKey(name));
      if (mine.length === 1) {
        rider = mine[0].id;
        await c.query("UPDATE transport_bus_rider SET account_id=$3,stop_id=$4,source='self',note=NULL WHERE institution_id=$1 AND id=$2",
          [s.institution, rider, s.account, i.stop]);
      } else rider = (await c.query<{ id: string }>(`INSERT INTO transport_bus_rider(institution_id,bus_id,stop_id,name,kind,account_id,source)
        VALUES($1,$2,$3,$4,$5,$6,'self') RETURNING id`, [s.institution, i.bus, i.stop, name.trim().slice(0, 160) || "Unnamed rider", kind, s.account])).rows[0].id;
    }
    await c.query(`INSERT INTO transport_bus_change(institution_id,account_id,rider_id,from_bus,from_stop,to_bus,to_stop)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [s.institution, s.account, rider, current?.bus_id ?? null, current?.stop_id ?? null, i.bus, i.stop]);
    await audit(c, s, i.bus, "transport.bus_list_rider_changed");
    return rider!;
  });
}

const seenInput = z.object({ change: z.union([z.literal(""), z.uuid()]) });
/** Marks one rider change, or every unseen one, as seen. Admin or transport. */
export async function markBusChangesSeen(s: Scope, raw: unknown) {
  const i = seenInput.parse(raw);
  return transaction(async c => {
    await holdMember(c, s, officeWrite);
    const { rowCount } = await c.query(`UPDATE transport_bus_change SET seen_at=clock_timestamp(),seen_by=$2
      WHERE institution_id=$1 AND seen_at IS NULL AND ($3::uuid IS NULL OR id=$3::uuid)`, [s.institution, s.account, i.change || null]);
    await audit(c, s, i.change || s.institution, "transport.bus_list_changes_seen", rowCount ?? 0);
    return rowCount ?? 0;
  });
}
