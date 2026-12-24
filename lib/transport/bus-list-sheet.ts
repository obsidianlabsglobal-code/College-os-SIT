// Bus list sheet: pure helpers for the college's own route sheet (bus, area, driver, route in-charge, riders in order with
// their pickup point, year and time). Nothing here reads the database, so the parser, the linking rule and the stop rail
// wording can be unit tested on their own. Sheets carry real people's names: tests use invented names only.
import { minutesClock, clockTime } from "../time-format";
import { clockText, sheetCells, sheetTime } from "./route-setup";
import { sameStopName, stopNameKey } from "./stop-names";

export const busSheetMaxBytes = 120_000;
const maxRows = 3_000, maxBuses = 40, maxStops = 150;

type Column = "route" | "area" | "driver" | "driver phone" | "incharge" | "incharge phone" | "no" | "name" | "pickup" | "year" | "time";
const aliases: Record<string, Column> = {
  "route": "route", "route code": "route", "route no": "route", "route number": "route", "bus": "route", "bus no": "route", "bus number": "route", "bus code": "route", "code": "route",
  "area": "area", "route name": "area", "place": "area", "locality": "area", "region": "area",
  "driver": "driver", "driver name": "driver",
  "driver phone": "driver phone", "driver mobile": "driver phone", "driver number": "driver phone", "driver contact": "driver phone", "driver ph": "driver phone", "driver phone no": "driver phone", "driver mobile no": "driver phone",
  "incharge": "incharge", "in charge": "incharge", "route incharge": "incharge", "route in charge": "incharge", "incharge name": "incharge", "in charge name": "incharge", "faculty incharge": "incharge", "bus incharge": "incharge",
  "incharge phone": "incharge phone", "in charge phone": "incharge phone", "incharge mobile": "incharge phone", "incharge number": "incharge phone", "incharge contact": "incharge phone", "in charge mobile": "incharge phone", "incharge phone no": "incharge phone",
  "no": "no", "sl no": "no", "s no": "no", "sno": "no", "slno": "no", "serial": "no", "serial no": "no", "#": "no", "number": "no",
  "name": "name", "student name": "name", "rider": "name", "rider name": "name", "student": "name", "name of the student": "name", "passenger": "name",
  "pickup": "pickup", "pickup point": "pickup", "pick up point": "pickup", "pick up": "pickup", "pickup stop": "pickup", "stop": "pickup", "stop name": "pickup", "boarding point": "pickup", "bus stop": "pickup",
  "year": "year", "study year": "year", "class": "year",
  "time": "time", "pickup time": "time", "pick up time": "time", "timing": "time", "timings": "time",
};
const required: Column[] = ["route", "name", "pickup"];

/** Lower case, punctuation and spaces dropped: "N.R. Square" and "nr square" are one pickup point. */
export const stopKey = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** Names compared for linking: lower case, a leading Mr/Ms/Mrs/Miss/Dr/Prof dropped, dots dropped, spaces collapsed. */
export function nameKey(v: string) {
  let s = v.normalize("NFKC").toLowerCase().trim();
  for (let i = 0; i < 3; i++) s = s.replace(/^(?:mr|mrs|ms|miss|dr|prof|professor)(?:\.\s*|\s+)/, "");
  return s.replace(/\./g, "").replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
}
const codeKey = (v: string) => v.toLowerCase().replace(/\s+/g, "");
const looksLikeEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
/** A phone as digits only, or null when it is not 7 to 15 digits. */
export function phoneDigits(v: string) {
  const d = v.replace(/\D/g, "");
  return /^\d{7,15}$/.test(d) ? d : null;
}
export const riderKind = (year: string | null): "student" | "faculty" => year && /faculty|staff|teacher|lecturer|professor/i.test(year) ? "faculty" : "student";

/** "7:45 AM" from minutes after midnight. */
export function twelveHour(minutes: number) {
  return minutesClock(minutes);
}
/** "7:52 AM" for an instant, in Asia/Kolkata. */
export function twelveHourAt(iso: string) {
  return clockTime(iso);
}
/** Minutes after midnight from a Postgres time ("07:45:00"), or null. */
export function timeMinutes(value: string | null) {
  const m = value ? /^(\d{2}):(\d{2})/.exec(value) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export type BusSheetStop = { label: string; key: string; time: number | null };
export type BusSheetRider = { row: number; listNo: number | null; name: string; key: string; year: string | null;
  kind: "student" | "faculty"; stop: number | null; email: boolean };
export type BusSheetBus = { code: string; key: string; area: string; driverName: string | null; driverPhone: string | null;
  inchargeName: string | null; inchargePhone: string | null; stops: BusSheetStop[]; riders: BusSheetRider[]; notes: string[] };
export type OddRow = { code: string | null; row: number | null; text: string };
export type BusSheet = { problems: string[]; buses: BusSheetBus[]; odd: OddRow[]; duplicates: number; rows: number };

const empty = (problem: string): BusSheet => ({ problems: [problem], buses: [], odd: [], duplicates: 0, rows: 0 });
const trimmed = (v: string) => v.replace(/\s+/g, " ").trim();

/** Reads a pasted or uploaded bus list (tab-separated or CSV) into buses, their pickup points in order and their riders.
 * Never throws for bad rows: problems with single rows are listed as odd rows for the office to check. */
export function parseBusSheet(text: string): BusSheet {
  if (!text.trim()) return empty("The sheet is empty.");
  if (new TextEncoder().encode(text).length > busSheetMaxBytes) return empty("The sheet is too large. Keep it under 120 KB (about 3,000 rows).");
  const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0];
  const delimiter = firstLine.includes("\t") ? "\t" : !firstLine.includes(",") && firstLine.includes(";") ? ";" : ",";
  const { rows: table, unclosed } = sheetCells(text, delimiter);
  if (unclosed) return empty("A quotation mark in the sheet is never closed. Check the last rows.");
  const [header, ...data] = table;
  const index = new Map<Column, number>();
  header.cells.forEach((h, i) => {
    const key = aliases[h.toLowerCase().replace(/[^a-z0-9#]+/g, " ").trim()];
    if (key && !index.has(key)) index.set(key, i);
  });
  const missing = required.filter(c => !index.has(c));
  if (missing.length) return empty(`The first row must name the columns. Missing: ${missing.join(", ")}.`);
  if (!data.length) return empty("Add at least one rider row under the column names.");
  if (data.length > maxRows) return empty(`Use at most ${maxRows.toLocaleString("en-IN")} rows in one sheet.`);
  const get = (r: string[], c: Column) => trimmed(index.has(c) ? r[index.get(c)!] ?? "" : "");

  const odd: OddRow[] = [];
  const buses = new Map<string, BusSheetBus & { seen: Set<string>; numbers: number[] }>();
  let duplicates = 0;
  for (const line of data) {
    const rowNumber = line.line, r = line.cells, code = get(r, "route");
    if (!code) { odd.push({ code: null, row: rowNumber, text: `Row ${rowNumber} has no route, so it was left out.` }); continue; }
    if (code.length > 30) { odd.push({ code, row: rowNumber, text: `Row ${rowNumber}: keep the route code under 30 characters. Row left out.` }); continue; }
    let bus = buses.get(codeKey(code));
    if (!bus) {
      if (buses.size >= maxBuses) return empty(`Use at most ${maxBuses} routes in one sheet.`);
      bus = { code, key: codeKey(code), area: "", driverName: null, driverPhone: null, inchargeName: null, inchargePhone: null,
        stops: [], riders: [], notes: [], seen: new Set(), numbers: [] };
      buses.set(bus.key, bus);
    }
    const b = bus;
    // Route details come from the first row that has them.
    const area = get(r, "area"), driver = get(r, "driver"), incharge = get(r, "incharge");
    if (!b.area && area) b.area = area.slice(0, 80);
    if (!b.driverName && driver) b.driverName = driver.slice(0, 120);
    if (!b.inchargeName && incharge) b.inchargeName = incharge.slice(0, 120);
    for (const [column, field] of [["driver phone", "driverPhone"], ["incharge phone", "inchargePhone"]] as const) {
      const raw = get(r, column);
      if (!raw || b[field]) continue;
      const digits = phoneDigits(raw);
      if (digits) b[field] = digits;
      else odd.push({ code: b.code, row: rowNumber, text: `${b.code}: the ${column === "driver phone" ? "driver" : "in-charge"} phone on row ${rowNumber} is not 7 to 15 digits, so it was left out.` });
    }
    const noText = get(r, "no"), listNo = /^\d{1,4}$/.test(noText) ? Number(noText) : null;
    if (listNo !== null) b.numbers.push(listNo);
    const name = get(r, "name"), pickup = get(r, "pickup").slice(0, 120), year = get(r, "year").slice(0, 40) || null, timeText = get(r, "time");
    const time = timeText ? sheetTime(timeText) : null;
    if (timeText && time === null) odd.push({ code: b.code, row: rowNumber, text: `${b.code}: the time “${timeText}” on row ${rowNumber} could not be read.` });
    let stop: number | null = null;
    if (pickup) {
      const key = stopKey(pickup);
      stop = b.stops.findIndex(s => s.key === key);
      if (stop < 0) {
        if (b.stops.length >= maxStops) return empty(`${b.code}: use at most ${maxStops} pickup points on one route.`);
        stop = b.stops.push({ label: pickup, key, time }) - 1;
      } else if (b.stops[stop].time === null && time !== null) b.stops[stop].time = time;
    }
    if (!name) { odd.push({ code: b.code, row: rowNumber, text: `${b.code}: row ${rowNumber}${listNo !== null ? ` (no. ${listNo})` : ""} has no name, so no rider was added.` }); continue; }
    const key = nameKey(name);
    const signature = `${key}|${pickup ? stopKey(pickup) : ""}|${(year ?? "").toLowerCase()}`;
    if (b.seen.has(signature)) {
      duplicates++;
      odd.push({ code: b.code, row: rowNumber, text: `${b.code}: row ${rowNumber} repeats ${name} at the same pickup point, so it was skipped.` });
      continue;
    }
    b.seen.add(signature);
    const email = looksLikeEmail(name);
    if (email) odd.push({ code: b.code, row: rowNumber, text: `${b.code}: row ${rowNumber} has an email address in place of a name (${name}).` });
    if (!pickup) odd.push({ code: b.code, row: rowNumber, text: `${b.code}: ${name} (row ${rowNumber}) has no pickup point.` });
    b.riders.push({ row: rowNumber, listNo, name: name.slice(0, 160), key, year, kind: riderKind(year), stop, email });
  }

  const out: BusSheetBus[] = [];
  for (const b of buses.values()) {
    if (!b.area) b.area = b.code;
    if (!b.driverName) odd.push({ code: b.code, row: null, text: `${b.code} has no driver name.` });
    // Gaps and repeats in the sheet's own row numbers.
    const numbers = [...new Set(b.numbers)].sort((x, y) => x - y);
    const gaps: number[] = [];
    for (let i = 1; i < numbers.length && gaps.length <= 20; i++) for (let n = numbers[i - 1] + 1; n < numbers[i] && gaps.length <= 20; n++) gaps.push(n);
    if (gaps.length) odd.push({ code: b.code, row: null, text: `${b.code}: list ${gaps.length === 1 ? "number" : "numbers"} ${gaps.slice(0, 20).join(", ")}${gaps.length > 20 ? " and more" : ""} ${gaps.length === 1 ? "is" : "are"} missing.` });
    const repeats = numbers.filter(n => b.numbers.filter(x => x === n).length > 1);
    if (repeats.length) odd.push({ code: b.code, row: null, text: `${b.code}: list ${repeats.length === 1 ? "number" : "numbers"} ${repeats.slice(0, 20).join(", ")} ${repeats.length === 1 ? "appears" : "appear"} more than once.` });
    // Times are kept as written; a stop listed earlier than the one before it is only pointed out.
    for (let i = 1; i < b.stops.length; i++) {
      const before = b.stops.slice(0, i).map(s => s.time).filter((t): t is number => t !== null).at(-1), now = b.stops[i].time;
      if (before !== undefined && now !== null && now < before) {
        const note = `${b.code}: ${b.stops[i].label} is listed at ${twelveHour(now)}, earlier than the stop before it (${twelveHour(before)}). Times are kept as written.`;
        odd.push({ code: b.code, row: null, text: note });
      }
    }
    out.push({ code: b.code, key: b.key, area: b.area, driverName: b.driverName, driverPhone: b.driverPhone, inchargeName: b.inchargeName,
      inchargePhone: b.inchargePhone, stops: b.stops, riders: b.riders, notes: b.notes });
  }
  // The same person on two routes.
  const routesOf = new Map<string, { name: string; codes: string[] }>();
  for (const b of out) for (const r of b.riders) {
    if (!r.key || r.email) continue;
    const e = routesOf.get(r.key) ?? { name: r.name, codes: [] };
    if (!e.codes.includes(b.code)) e.codes.push(b.code);
    routesOf.set(r.key, e);
  }
  const shared: { text: string; codes: string[] }[] = [];
  for (const e of routesOf.values()) if (e.codes.length > 1) {
    const text = `${e.name} is listed on ${e.codes.length} routes: ${e.codes.join(", ")}.`;
    odd.push({ code: null, row: null, text });
    shared.push({ text, codes: e.codes });
  }
  // Each bus keeps its own notes (and notes about people it shares with another route) for the office page.
  for (const b of out) b.notes = [...odd.filter(o => o.code === b.code).map(o => o.text),
    ...shared.filter(x => x.codes.includes(b.code)).map(x => x.text)].slice(0, 200);
  return { problems: [], buses: out, odd, duplicates, rows: data.length };
}

/** How many times each normalized name appears among all riders of the sheet. */
export function sheetNameCounts(sheet: Pick<BusSheet, "buses">) {
  const counts = new Map<string, number>();
  for (const b of sheet.buses) for (const r of b.riders) if (r.key) counts.set(r.key, (counts.get(r.key) ?? 0) + 1);
  return counts;
}

/** Linking rule: a student rider is linked to an account only when exactly one active student account has a name that
 * normalizes to the same text AND that name appears only once in the whole sheet. Faculty rows are never auto-linked.
 * Returns account ids keyed by "busIndex:riderIndex". */
export function pickLinks(sheet: Pick<BusSheet, "buses">, students: readonly { id: string; name: string }[]) {
  const counts = sheetNameCounts(sheet);
  const byName = new Map<string, string[]>();
  for (const s of students) {
    const key = nameKey(s.name);
    if (!key) continue;
    const ids = byName.get(key) ?? [];
    if (!ids.includes(s.id)) ids.push(s.id);
    byName.set(key, ids);
  }
  const links = new Map<string, string>();
  sheet.buses.forEach((b, bi) => b.riders.forEach((r, ri) => {
    if (r.kind !== "student" || r.email || !r.key || counts.get(r.key) !== 1) return;
    const ids = byName.get(r.key);
    if (ids?.length === 1) links.set(`${bi}:${ri}`, ids[0]);
  }));
  return links;
}

/**
 * Pickup points the sheet only wrote differently. `old` is the bus's list before, `next` the sheet's, both in pickup order;
 * `match` holds, for each point of `next`, the index in `old` with the same name, or -1. A point that left and a point that came
 * are the same stop when they sit between the same two stops that stayed and their names look alike, or one name holds the other
 * ("Rose Garden", "Rose Garden School") and the bus is there at the same minute. Any other name is another place, even at the
 * same minute: its riders are asked, not moved. Returns [next, old] pairs.
 */
export function renamedStops(old: readonly { label: string; time: number | null }[], next: readonly { label: string; time: number | null }[], match: readonly number[]) {
  const stayed = new Set(match.filter(x => x >= 0));
  const gapOf = (at: number, length: number, kept: (n: number) => number) => {
    let a = at - 1, b = at + 1;
    while (a >= 0 && kept(a) < 0) a--;
    while (b < length && kept(b) < 0) b++;
    return `${a >= 0 ? kept(a) : "start"}:${b < length ? kept(b) : "end"}`;
  };
  const left = old.flatMap((x, n) => stayed.has(n) ? [] : [{ ...x, n, gap: gapOf(n, old.length, k => stayed.has(k) ? k : -1) }]);
  const came = next.flatMap((x, n) => match[n]! >= 0 ? [] : [{ ...x, n, gap: gapOf(n, next.length, k => match[k]!) }]);
  const holds = (a: string, b: string) => a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a));
  const pairs: [number, number][] = [], used = new Set<number>(), done = new Set<number>();
  for (const same of [(l: typeof left[0], c: typeof came[0]) => sameStopName(l.label, c.label),
    (l: typeof left[0], c: typeof came[0]) => c.time !== null && l.time === c.time && holds(stopNameKey(l.label), stopNameKey(c.label))])
    for (const c of came) {
      const was = done.has(c.n) ? undefined : left.find(l => !used.has(l.n) && l.gap === c.gap && same(l, c));
      if (was) { pairs.push([c.n, was.n]); done.add(c.n); used.add(was.n); }
    }
  return pairs;
}

export const sheetTimeText = (t: number | null) => (t === null ? null : clockText(t));

// ---------- Stop rail wording, shared by the rider, parent and office views ----------

export type RailStop = { id: string; label: string; planned: number | null; expected: string | null; passed: boolean; riders?: number | null;
  /** The route stop this pickup point runs as, when the bus is set up for trips: live stops match it before the name. */
  routeStop?: string | null };

/** Index of the last passed stop (-1 when none has been passed yet). */
export const railPosition = (stops: readonly RailStop[]) => stops.reduce((last, s, i) => (s.passed ? i : last), -1);

/** The line above the rail: where the bus is when live, otherwise that times are planned. */
export function railSummary(stops: readonly RailStop[], live: boolean, now = new Date()) {
  if (!live) return "Planned times. Live position shows when the driver starts the trip.";
  const at = railPosition(stops), next = stops[at + 1];
  if (!next) return at >= 0 ? `Reached ${stops[at].label}, the last stop.` : "Planned times. Live position shows when the driver starts the trip.";
  const minutes = next.expected ? Math.max(0, Math.ceil((Date.parse(next.expected) - now.getTime()) / 60_000)) : null;
  const when = minutes === null ? "" : minutes === 0 ? " now" : ` in ${minutes} min`;
  return at >= 0 ? `Reached ${stops[at].label}, next ${next.label}${when}` : `On the way to ${next.label}${when}`;
}

/** Live trip stops matched to the sheet's pickup points, by the linked route stop when there is one, else by name:
 * passed and expected times where one matches. */
export function mergeLive(stops: readonly RailStop[], live: readonly { id?: string; label: string; passed: boolean; expected: string | null }[]): RailStop[] {
  const byKey = new Map(live.map(t => [stopKey(t.label), t]));
  const byId = new Map(live.flatMap(t => t.id ? [[t.id, t] as const] : []));
  const merged = stops.map(s => {
    const t = (s.routeStop ? byId.get(s.routeStop) : undefined) ?? byKey.get(stopKey(s.label));
    return t ? { ...s, passed: t.passed, expected: t.passed ? null : t.expected } : s;
  });
  // A stop with no live match counts as passed when a later stop has been passed.
  const last = railPosition(merged);
  return merged.map((s, i) => (i < last && !s.passed ? { ...s, passed: true, expected: null } : s));
}
