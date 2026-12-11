// Transport office route setup: pure helpers shared by the map editor, the spreadsheet import and their server actions.
// Nothing here reads the database, so the parser and the stop-list rules can be unit tested on their own.

export type DraftStop = { id?: string; label: string; lat: number; lon: number; offset: number };
export type Direction = "inbound" | "outbound";

export const maxStops = 100;
export const importMaxBytes = 64_000;
const importMaxRows = 1_500;
const importMaxRoutes = 30;

/** Minutes after midnight for a 24-hour "HH:MM", or null. */
export function clockMinutes(value: string) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
export const clockText = (minutes: number) =>
  `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Pickup times as people type them in a sheet: 07:05, 7:05, 7:05:00, 7:05 AM, 07:05 pm. Returns minutes after midnight. */
export function sheetTime(value: string) {
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*([ap])\.?\s?m\.?$/i.exec(value.trim()) ?? /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59) return null;
  if (m[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (m[3].toLowerCase() === "p" ? 12 : 0);
  } else if (hour > 23) return null;
  return hour * 60 + minute;
}

const sixPlaces = (n: number) => Math.round(n * 1e6) / 1e6;

/** The same rules the existing "Save ordered stop list" step applies, checked before anything is written. */
export function stopListProblem(stops: DraftStop[]): string | null {
  if (stops.length < 2) return "Add at least two stops.";
  if (stops.length > maxStops) return `Use at most ${maxStops} stops on one route.`;
  for (const [i, s] of stops.entries()) {
    const name = s.label.trim();
    if (!name) return `Stop ${i + 1} needs a name.`;
    if (name.length > 120) return `Stop ${i + 1}: keep the name under 120 characters.`;
    if (!Number.isFinite(s.lat) || s.lat < -90 || s.lat > 90 || !Number.isFinite(s.lon) || s.lon < -180 || s.lon > 180)
      return `Stop ${i + 1} (${name}) needs a position on the map.`;
    if (!Number.isInteger(s.offset) || s.offset < 0 || s.offset > 1439) return `Stop ${i + 1} (${name}) needs a pickup time.`;
  }
  if (stops[0].offset !== 0) return "The first stop starts the route at minute 0.";
  const later = stops.findIndex((s, i) => i > 0 && s.offset <= stops[i - 1].offset);
  if (later > 0) return `Stop ${later + 1} (${stops[later].label.trim()}) must be picked up after stop ${later}.`;
  const seen = new Set<string>();
  for (const [i, s] of stops.entries()) {
    const key = s.label.trim().toLowerCase();
    if (seen.has(key)) return `Stop ${i + 1}: two stops on one route can’t share the name “${s.label.trim()}”.`;
    seen.add(key);
  }
  return null;
}

/** Two stop lists say the same thing (order, names, positions to 6 places, minutes). */
export function sameStops(a: DraftStop[], b: DraftStop[]) {
  return a.length === b.length && a.every((s, i) => s.label.trim() === b[i].label.trim() && sixPlaces(s.lat) === sixPlaces(b[i].lat) &&
    sixPlaces(s.lon) === sixPlaces(b[i].lon) && s.offset === b[i].offset);
}

// ---------- Spreadsheet import (CSV, or rows pasted straight from Excel / Google Sheets, which arrive tab-separated) ----------

export const routeSheetColumns = ["route code", "route name", "stop order", "stop name", "latitude", "longitude", "pickup time"] as const;
export const routeSheetHeader = "route_code,route_name,stop_order,stop_name,latitude,longitude,pickup_time,direction";
type Column = (typeof routeSheetColumns)[number] | "direction";
const aliases: Record<string, Column> = {
  "route code": "route code", "code": "route code", "route": "route code", "route no": "route code", "route number": "route code",
  "route name": "route name", "name": "route name",
  "stop order": "stop order", "order": "stop order", "stop no": "stop order", "stop number": "stop order", "sequence": "stop order", "seq": "stop order",
  "stop name": "stop name", "stop": "stop name",
  "latitude": "latitude", "lat": "latitude",
  "longitude": "longitude", "lon": "longitude", "lng": "longitude", "long": "longitude",
  "pickup time": "pickup time", "pick up time": "pickup time", "time": "pickup time", "pickup": "pickup time",
  "direction": "direction",
};

export type SheetRow = { row: number; code: string; name: string; order: string; stop: string; lat: string; lon: string; time: string;
  direction: Direction; errors: string[] };
export type SheetRoute = { code: string; name: string; direction: Direction; first: string; stops: DraftStop[]; rows: number[] };
export type RouteSheet = { problems: string[]; rows: SheetRow[]; routes: SheetRoute[] };

export function sheetCells(text: string, delimiter: string) {
  const rows: { line: number; cells: string[] }[] = [];
  let row: string[] = [], field = "", quoted = false, line = 1, start = 1;
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n") + "\n";
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else { if (ch === "\n") line++; field += ch; }
      continue;
    }
    if (ch === '"' && !field.trim()) { field = ""; quoted = true; continue; }
    if (ch === delimiter || ch === "\n") {
      row.push(field.trim()); field = "";
      if (ch === "\n") {
        if (row.some(c => c)) rows.push({ line: start, cells: row });
        row = []; line++; start = line;
      }
      continue;
    }
    field += ch;
  }
  return { rows, unclosed: quoted };
}

const directionOf = (value: string): Direction | null => {
  const v = value.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (!v || ["inbound", "to campus", "to college", "in", "morning"].includes(v)) return "inbound";
  if (["outbound", "from campus", "from college", "out", "evening"].includes(v)) return "outbound";
  return null;
};

/** Reads a route sheet into a preview. Never throws for bad rows: each row carries its own problems so the office can fix them. */
export function parseRouteSheet(text: string): RouteSheet {
  const problems: string[] = [];
  if (!text.trim()) return { problems: ["The file is empty."], rows: [], routes: [] };
  if (new TextEncoder().encode(text).length > importMaxBytes) return { problems: ["The file is too large. Keep it under 64 KB (about 1,500 stop rows)."], rows: [], routes: [] };
  const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0];
  const delimiter = firstLine.includes("\t") ? "\t" : !firstLine.includes(",") && firstLine.includes(";") ? ";" : ",";
  const { rows: table, unclosed } = sheetCells(text, delimiter);
  if (unclosed) return { problems: ["A quotation mark in the file is never closed. Check the last rows."], rows: [], routes: [] };
  const [header, ...data] = table;
  const index = new Map<Column, number>();
  header.cells.forEach((h, i) => {
    const key = aliases[h.toLowerCase().replace(/[\s_\-]+/g, " ").replace(/[^a-z ]/g, "").trim()];
    if (key && !index.has(key)) index.set(key, i);
  });
  const missing = routeSheetColumns.filter(c => !index.has(c));
  if (missing.length) return { problems: [`The first row must name the columns. Missing: ${missing.join(", ")}.`], rows: [], routes: [] };
  if (!data.length) return { problems: ["Add at least one stop row under the column names."], rows: [], routes: [] };
  if (data.length > importMaxRows) return { problems: [`Use at most ${importMaxRows} stop rows in one file.`], rows: [], routes: [] };

  const get = (r: string[], c: Column) => (index.has(c) ? r[index.get(c)!] ?? "" : "");
  const rows: SheetRow[] = data.map(({ line, cells: r }) => {
    const errors: string[] = [];
    const code = get(r, "route code"), name = get(r, "route name"), order = get(r, "stop order"), stop = get(r, "stop name");
    const lat = get(r, "latitude"), lon = get(r, "longitude"), time = get(r, "pickup time");
    const direction = directionOf(get(r, "direction"));
    if (!code) errors.push("Route code is empty.");
    else if (code.length > 30) errors.push("Route code is longer than 30 characters.");
    if (!name) errors.push("Route name is empty.");
    else if (name.length > 120) errors.push("Route name is longer than 120 characters.");
    if (!/^\d{1,3}$/.test(order) || Number(order) < 1) errors.push("Stop order must be a whole number from 1.");
    if (!stop) errors.push("Stop name is empty.");
    else if (stop.length > 120) errors.push("Stop name is longer than 120 characters.");
    const la = Number(lat), lo = Number(lon);
    if (!/^-?\d+(\.\d+)?$/.test(lat) || la < -90 || la > 90) errors.push("Latitude must be a number between -90 and 90.");
    if (!/^-?\d+(\.\d+)?$/.test(lon) || lo < -180 || lo > 180) errors.push("Longitude must be a number between -180 and 180.");
    if (la === 0 && lo === 0) errors.push("Latitude and longitude are both 0. Copy the stop’s real position.");
    if (sheetTime(time) === null) errors.push("Pickup time must look like 07:05 or 7:05 AM.");
    if (!direction) errors.push("Direction must be To campus or From campus.");
    if ([code, name, stop].some(v => /[\x00-\x1f\x7f]/.test(v))) errors.push("Remove line breaks and hidden characters from this row.");
    return { row: line, code, name, order, stop, lat, lon, time, direction: direction ?? "inbound", errors };
  });

  const groups = new Map<string, SheetRow[]>();
  for (const r of rows) if (r.code) {
    const key = JSON.stringify([r.code.toLowerCase(), r.direction]);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  if (groups.size > importMaxRoutes) problems.push(`Use at most ${importMaxRoutes} routes in one file.`);
  const routes: SheetRoute[] = [];
  for (const group of groups.values()) {
    const named = group.find(r => r.name)?.name ?? "";
    for (const r of group) {
      if (r.code !== group[0].code) r.errors.push(`Write the route code exactly as in row ${group[0].row} (${group[0].code}).`);
      if (r.name && r.name !== named) r.errors.push(`Route ${r.code} is called “${named}” in an earlier row. Use one name per route.`);
    }
    const sorted = [...group].sort((a, b) => Number(a.order) - Number(b.order) || a.row - b.row);
    for (const [i, r] of sorted.entries()) {
      const prior = sorted.slice(0, i);
      if (prior.some(p => p.order === r.order || Number(p.order) === Number(r.order))) r.errors.push(`Stop order ${r.order} is used twice on route ${r.code}.`);
      if (r.stop && prior.some(p => p.stop.toLowerCase() === r.stop.toLowerCase())) r.errors.push(`“${r.stop}” is listed twice on route ${r.code}.`);
      const t = sheetTime(r.time), before = i ? sheetTime(sorted[i - 1].time) : null;
      if (t !== null && before !== null && t <= before) r.errors.push(`Pickup time must be later than stop ${sorted[i - 1].order} (${sorted[i - 1].time}).`);
    }
    if (group.length < 2) group[0].errors.push(`Route ${group[0].code} needs at least two stops.`);
    if (group.length > maxStops) group[0].errors.push(`Route ${group[0].code} has more than ${maxStops} stops.`);
    const start = sheetTime(sorted[0].time) ?? 0;
    routes.push({ code: group[0].code, name: named, direction: group[0].direction, first: clockText(start), rows: sorted.map(r => r.row),
      stops: sorted.map(r => ({ label: r.stop, lat: sixPlaces(Number(r.lat)), lon: sixPlaces(Number(r.lon)), offset: (sheetTime(r.time) ?? 0) - start })) });
  }
  return { problems, rows, routes };
}

export const sheetErrorCount = (sheet: RouteSheet) => sheet.problems.length + sheet.rows.filter(r => r.errors.length).length;

// ---------- Map tiles: the same OpenStreetMap source the rider map uses ----------

/** The rider map's tile source (NEXUS_TRANSPORT_TILE_TEMPLATE, default OpenStreetMap), only when tiles are switched on. */
export function transportTileTemplate() {
  const configured = process.env.NEXUS_TRANSPORT_TILE_TEMPLATE ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  return process.env.NEXUS_TRANSPORT_TILES_ENABLED === "true" && /^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9/e_.{}-]+$/.test(configured) &&
    ["{z}", "{x}", "{y}"].every(x => configured.includes(x)) ? configured : null;
}

const tile = 256;
export const editorWidth = 640, editorHeight = 400;
export type View = { lat: number; lon: number; zoom: number };
/** Web Mercator pixel position at a zoom level (256-pixel tiles). */
export function worldPixel(lat: number, lon: number, zoom: number): [number, number] {
  const n = 2 ** zoom * tile, y = Math.tan(Math.min(85.05112878, Math.max(-85.05112878, lat)) * Math.PI / 180);
  return [(lon + 180) / 360 * n, (1 - Math.asinh(y) / Math.PI) * n / 2];
}
export function pixelPosition(x: number, y: number, zoom: number) {
  const n = 2 ** zoom * tile;
  const lon = x / n * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
  return { lat: sixPlaces(lat), lon: sixPlaces(((lon + 540) % 360) - 180) };
}
/** Screen position (in editor units) of a coordinate, and the tiles that cover the view. */
export function editorLayout(view: View) {
  const [cx, cy] = worldPixel(view.lat, view.lon, view.zoom);
  const left = cx - editorWidth / 2, top = cy - editorHeight / 2, count = 2 ** view.zoom;
  const tiles: { x: number; y: number; z: number; left: number; top: number }[] = [];
  for (let x = Math.floor(left / tile); x <= Math.floor((left + editorWidth - 1) / tile); x++)
    for (let y = Math.floor(top / tile); y <= Math.floor((top + editorHeight - 1) / tile); y++)
      if (y >= 0 && y < count) tiles.push({ x: ((x % count) + count) % count, y, z: view.zoom, left: x * tile - left, top: y * tile - top });
  return {
    tiles,
    toScreen: (lat: number, lon: number): [number, number] => { const [x, y] = worldPixel(lat, lon, view.zoom); return [x - left, y - top]; },
    toPosition: (sx: number, sy: number) => pixelPosition(left + sx, top + sy, view.zoom),
  };
}
/** A view that shows every point with a margin; null when there are no points. */
export function fitView(points: { lat: number; lon: number }[]): View | null {
  const ok = points.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (!ok.length) return null;
  for (let zoom = 17; zoom >= 3; zoom--) {
    const xy = ok.map(p => worldPixel(p.lat, p.lon, zoom));
    const xs = xy.map(p => p[0]), ys = xy.map(p => p[1]);
    if (Math.max(...xs) - Math.min(...xs) <= editorWidth - 80 && Math.max(...ys) - Math.min(...ys) <= editorHeight - 80 || zoom === 3) {
      const c = pixelPosition((Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2, zoom);
      return { ...c, zoom };
    }
  }
  return null;
}
/** "12.3051, 76.6551" or "12.3051 76.6551", as copied from a maps app. */
export function typedPosition(value: string) {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(value);
  if (!m) return null;
  const lat = Number(m[1]), lon = Number(m[2]);
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 ? { lat: sixPlaces(lat), lon: sixPlaces(lon) } : null;
}
