import { clockTime, wallTime } from "../../time-format";
import { z } from "zod";
import { WorkflowError } from "../../assignments";
import type { Scope } from "../../scope";
import { officeTripLoads } from "../../transport/boarding";
import { transportCatalog } from "../../transport/catalog";
import { renderDisruption } from "../../transport/disruption-copy";
import { officeDisruptions } from "../../transport/disruptions";
import { computeTransportEta } from "../../transport/eta";
import { officeEtaFeedback } from "../../transport/feedback";
import { changeMaintenance, maintenanceCoordination } from "../../transport/maintenance";
import { distanceMeters } from "../../transport/osmand";
import { routeStopDemand, transportOversight } from "../../transport/oversight";
import { officeTrackHistory, type OfficeTrack } from "../../transport/telemetry";
import { officeTripStatus } from "../../transport/trips";
import { count, defineAgent, formatDate, formatDateTime, localDate, optionalText, plural, type AgentTool, type CatalogAgent,
  type FieldOption, type PreviewItem } from "./types";

// AURA catalog · campus operations, transport (AGCP). Transport office agents over records the office may already read.
// Every agent reads through the transport domain readers (each checks an active transport office membership in SQL),
// shows counts rather than riders, and leaves route edits, rider notices and repairs with the transport office.

const unavailable = () => new WorkflowError("This AURA agent is unavailable in this workspace.");
const office = "Transport office membership";
const uuid = z.uuid();

const kindLabels: Record<string, string> = {
  puncture: "flat tyre", breakdown: "breakdown", road_block: "road closure", accident_no_injuries: "accident, no injuries reported",
  accident_injury: "accident with an injury", heavy_traffic: "heavy traffic", weather_flooding: "weather or flooding", fuel: "fuel issue",
  driver_delayed: "late running", route_diverted: "route diversion", trip_cancelled: "trip cancelled",
};
const kindLabel = (kind: string) => kindLabels[kind] ?? "disruption";
const stageLabels: Record<string, string> = { initial: "first notice", update: "update", all_clear: "all clear", cancelled: "withdrawn" };

const ist = (value: Date | string | number) => clockTime(new Date(value));
const istDay = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(value);
const minutesBetween = (from: Date | string | number, to: Date | string | number) => Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000);
const one = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
const ago = (minutes: number) => (minutes < 1 ? "less than a minute ago" : `${plural(minutes, "minute")} ago`);
const dayLabel = (day: string) => formatDate(`${day}T12:00:00+05:30`);

// ---- Tools: each wraps one existing access-checked transport reader. ----
type RouteArgs = { route?: string; days: number };
const catalogTool: AgentTool<Awaited<ReturnType<typeof transportCatalog>>> = {
  name: "read_route_catalog", domainService: "transportCatalog", permission: office,
  run: ({ scope }) => transportCatalog(scope), count: catalog => catalog?.routes.length ?? 0,
};
const stopDemandTool: AgentTool<Awaited<ReturnType<typeof routeStopDemand>>> = {
  name: "read_stop_demand", domainService: "routeStopDemand", permission: office,
  run: ({ scope }, args) => { const a = args as Required<RouteArgs>; return routeStopDemand(scope, a.route, a.days); },
};
const tripLoadsTool: AgentTool<Awaited<ReturnType<typeof officeTripLoads>>> = {
  name: "read_trip_loads", domainService: "officeTripLoads", permission: office,
  run: ({ scope }, args) => { const a = args as RouteArgs; return officeTripLoads(scope, a.days, a.route); },
};
const screeningTool: AgentTool<Awaited<ReturnType<typeof transportOversight>>> = {
  name: "read_route_screening", domainService: "transportOversight", permission: office,
  run: ({ scope }) => transportOversight(scope), count: result => result.insights.length,
};
const statusTool: AgentTool<Awaited<ReturnType<typeof officeTripStatus>>> = {
  name: "read_trip_status", domainService: "officeTripStatus", permission: office,
  run: ({ scope }, args) => officeTripStatus(scope, (args as { day: string }).day),
};
const disruptionsTool: AgentTool<Awaited<ReturnType<typeof officeDisruptions>>> = {
  name: "read_disruptions", domainService: "officeDisruptions", permission: office,
  run: ({ scope }) => officeDisruptions(scope), count: result => result.events.length,
};
const tracksTool: AgentTool<Awaited<ReturnType<typeof officeTrackHistory>>> = {
  name: "read_trip_tracks", domainService: "officeTrackHistory", permission: office,
  run: ({ scope }, args) => { const a = args as RouteArgs; return officeTrackHistory(scope, a.days, a.route); },
};
const feedbackTool: AgentTool<Awaited<ReturnType<typeof officeEtaFeedback>>> = {
  name: "read_timing_feedback", domainService: "officeEtaFeedback", permission: office, run: ({ scope }) => officeEtaFeedback(scope),
};
const maintenanceTool: AgentTool<Awaited<ReturnType<typeof maintenanceCoordination>>> = {
  name: "read_maintenance", domainService: "maintenanceCoordination", permission: office,
  run: ({ scope }, args) => maintenanceCoordination(scope, (args as { days: number }).days),
  count: result => result.vehicles.length + result.faults.length,
};

// ---- Choices read for the caller, and the matching access checks. ----
async function routeOptions(scope: Scope): Promise<FieldOption[]> {
  if (scope.role !== "transport") return [];
  return ((await transportCatalog(scope))?.routes ?? []).filter(route => route.published_revision !== null)
    .map(route => ({ value: route.id, label: `${route.code} · ${route.label}` }));
}
async function vehicleOptions(scope: Scope): Promise<FieldOption[]> {
  if (scope.role !== "transport") return [];
  return ((await transportCatalog(scope))?.vehicles ?? []).map(vehicle => ({ value: vehicle.id, label: vehicle.label }));
}
async function incidentOptions(scope: Scope): Promise<FieldOption[]> {
  if (scope.role !== "transport") return [];
  return (await officeDisruptions(scope)).events.filter(event => event.state === "open")
    .map(event => ({ value: event.id, label: `${event.vehicle} near ${event.location} · ${kindLabel(event.kind)}` }));
}
async function ownRoute(scope: Scope, route: string | undefined) {
  if (route === undefined) return;
  if (!(await routeOptions(scope)).some(option => option.value === route)) throw unavailable();
}
const routeField = (required: boolean) => ({ name: "route", label: "Route", type: "select" as const, required,
  hint: required ? "A route with a published stop list." : "Leave empty for every route.", options: routeOptions });

// ---- AGCP-001 Route planning ----
const planningInput = z.object({ route: uuid, days: count(7, 90).default(30) }).strict();
const MIN_TRIPS = 3;

/** AGCP-001: proposes stop and trip changes for one route from rider choices, boardings and trip loads. Read-only. */
export const routePlanning = defineAgent<z.infer<typeof planningInput>>({
  id: "aura.campus.route-planning", registryId: "AGCP-001", area: "campus", version: 1,
  label: "Route planning", description: "Propose stop and trip changes for a route from rider choices, recorded boardings and trip loads. Nothing is changed.",
  roles: ["transport"], generation: "deterministic",
  input: planningInput,
  fields: [routeField(true), { name: "days", label: "Days of records to use", type: "number", min: 7, max: 90, hint: "Completed trips of this many past days (default 30)." }],
  tools: [catalogTool, stopDemandTool, tripLoadsTool, screeningTool], maxToolCalls: 4,
  authorize: (scope, input) => ownRoute(scope, input.route),
  async prepare({ call, query }, input) {
    const catalog = await call(catalogTool);
    const route = catalog?.routes.find(item => item.id === input.route);
    if (!route) throw unavailable();
    const [stops, loads, screening] = await Promise.all([
      call(stopDemandTool, { route: input.route, days: input.days }), call(tripLoadsTool, { route: input.route, days: input.days }), call(screeningTool)]);
    const trips = loads.filter(trip => trip.state === "completed");
    const href = `/transport?${query}`;
    const proposals: PreviewItem[] = [];
    const judged = trips.length >= MIN_TRIPS;
    // End points stay: an inbound route ends at campus and an outbound one starts there.
    const middle = stops.slice(1, -1);
    const removals = new Set(judged ? middle.filter(stop => stop.riders === 0 && stop.boardings === 0).map(stop => stop.id) : []);
    for (const stop of middle) {
      if (removals.has(stop.id)) {
        proposals.push({ title: `Remove the stop ${stop.label}`, detail: `No current rider has chosen it and nobody boarded there on ${plural(trips.length, "completed trip")}.`, href, tone: "attention" });
        continue;
      }
      if (!judged || stop.boardings / trips.length >= 0.5 || stop.riders > 1) continue;
      const index = stops.findIndex(item => item.id === stop.id);
      const neighbour = [stops[index - 1], stops[index + 1]].filter(item => item && !removals.has(item.id))
        .sort((a, b) => b.boardings - a.boardings || a.order - b.order)[0];
      if (!neighbour) continue;
      proposals.push({ title: `Merge the stop ${stop.label} into ${neighbour.label}`,
        detail: `${plural(stop.boardings, "boarding")} on ${plural(trips.length, "completed trip")} (${one(stop.boardings / trips.length)} a trip) and ${plural(stop.riders, "current rider")}. ${neighbour.label} had ${plural(neighbour.boardings, "boarding")} and is ${plural(Math.abs(neighbour.offset - stop.offset), "minute")} away by the timetable.`,
        href, tone: "attention" });
    }
    const departures = [...new Set(trips.map(trip => trip.departure))].sort().map(departure => {
      const group = trips.filter(trip => trip.departure === departure);
      const seats = group.reduce((sum, trip) => sum + (trip.seats ?? 0), 0), boarded = group.reduce((sum, trip) => sum + trip.boarded, 0);
      const over = group.filter(trip => trip.seats !== null && trip.boarded > trip.seats).length;
      const full = group.filter(trip => trip.seats !== null && trip.boarded >= 0.9 * trip.seats).length;
      return { departure, trips: group.length, seats, boarded, over, full, peak: Math.max(...group.map(trip => trip.boarded)), seatsEach: group[0].seats };
    });
    for (const group of departures) {
      if (group.over >= 1 && group.full >= 2)
        proposals.push({ title: `Add a trip near ${wallTime(group.departure)} or use a larger bus`,
          detail: `${group.over} of ${plural(group.trips, "trip")} at ${wallTime(group.departure)} carried more riders than seats and ${group.full} were at least 90% full (highest ${group.peak} riders for ${group.seatsEach ?? "unrecorded"} seats).`,
          href, tone: "attention" });
    }
    const seats = trips.reduce((sum, trip) => sum + (trip.seats ?? 0), 0), boarded = trips.reduce((sum, trip) => sum + trip.boarded, 0);
    if (judged && seats && boarded / seats < 0.4) {
      const pair = screening.merge.find(item => item.routes.split(" + ").includes(route.code));
      if (pair) proposals.push({ title: `Combine with ${pair.routes.split(" + ").find(code => code !== route.code)}`,
        detail: `Both routes ran under 40% full over 30 days and share ${plural(pair.shared, "stop")}.`, href, tone: "attention" });
      else if (departures.length > 1) {
        const quiet = [...departures].sort((a, b) => a.boarded / Math.max(1, a.seats) - b.boarded / Math.max(1, b.seats))[0];
        proposals.push({ title: `Consider removing the ${wallTime(quiet.departure)} departure`,
          detail: `The route ran ${percent(boarded, seats)}% full overall; the ${wallTime(quiet.departure)} trips carried ${quiet.boarded} riders in ${quiet.seats} seats.`, href, tone: "attention" });
      }
    }
    return {
      summary: `${route.code} ${route.label}: ${plural(proposals.length, "proposed change")} from ${plural(trips.length, "completed trip")} in the last ${plural(input.days, "day")}. Nothing has been changed.`,
      sections: [
        { heading: "Proposed changes", items: proposals,
          empty: judged ? "The records do not support a stop or trip change in this period." : `Fewer than ${MIN_TRIPS} completed trips in this period, so stop use is not judged.` },
        { heading: "Stop use", empty: "This route has no published stops.",
          items: stops.map(stop => ({ title: `${stop.order}. ${stop.label}`, detail: `${plural(stop.riders, "current rider")} chose this stop · ${plural(stop.boardings, "boarding")} on completed trips`,
            tone: removals.has(stop.id) ? "attention" as const : "info" as const })) },
        { heading: "Trip loads by departure", empty: "No completed trip in this period.",
          items: departures.map(group => ({ title: `${wallTime(group.departure)} departure`,
            detail: `${plural(group.trips, "trip")} · ${group.boarded} riders in ${group.seats} seats (${percent(group.boarded, group.seats)}%) · highest ${group.peak}`,
            tone: group.over ? "attention" as const : "ok" as const })) },
      ],
      sources: ["Route stop list", "Rider stop choices", "Boarding records", "Trip records", "Route screening"],
      assumptions: [
        `A stop is judged only after ${MIN_TRIPS} completed trips; first and last stops are kept.`,
        "A stop is proposed for merging below half a boarding a trip with at most one current rider; for removal with no riders and no boardings.",
        "These are proposals. Route and stop edits stay with the transport office in Transport.",
      ],
    };
  },
});

// ---- AGCP-002 Transport status ----
const statusInput = z.object({ day: localDate.optional(), route: uuid.optional() }).strict();

/** AGCP-002: the day's trips as recorded, with tracker age and disruptions. Unknown stays unknown. Read-only. */
export const transportStatus = defineAgent<z.infer<typeof statusInput>>({
  id: "aura.campus.transport-status", registryId: "AGCP-002", area: "campus", version: 1,
  label: "Transport status", description: "Summarize the recorded state of a day's trips, how recent each bus position is and open disruptions.",
  roles: ["transport"], generation: "deterministic",
  input: statusInput,
  fields: [{ name: "day", label: "Service day", type: "date", hint: "Leave empty for today." }, routeField(false)],
  tools: [statusTool], maxToolCalls: 1,
  authorize: (scope, input) => ownRoute(scope, input.route),
  async prepare({ call, query, now }, input) {
    const day = input.day ?? istDay(now);
    const all = await call(statusTool, { day });
    const trips = all.filter(trip => !input.route || trip.route_id === input.route);
    const href = `/transport?${query}`;
    const running: PreviewItem[] = [], waiting: PreviewItem[] = [], finished: PreviewItem[] = [], incidents: PreviewItem[] = [];
    for (const trip of trips) {
      const title = `${trip.code} ${trip.route} · ${trip.vehicle}${trip.mode === "simulated" ? " (fictional simulation)" : ""}`;
      const departs = `departure ${ist(trip.departure)}`;
      const late = trip.started_at ? minutesBetween(trip.departure, trip.started_at) : null;
      const start = late === null ? "" : late > 5 ? ` · started ${plural(late, "minute")} late` : " · started on time";
      const open = trip.disruptions.filter(item => item.state === "open");
      for (const item of trip.disruptions) incidents.push({ title: `${trip.vehicle}: ${kindLabel(item.kind)}`,
        detail: `${item.state === "open" ? "Open" : "Closed"} · reported ${ist(item.created_at)}${item.overdue ? " · the promised rider update is overdue" : ""}`,
        href, tone: item.state === "open" ? "attention" : "info" });
      if (trip.state === "active") {
        let position = "no position recorded, location unknown";
        let behind = "";
        if (trip.position) {
          const age = Math.max(0, minutesBetween(trip.position.observedAt, now));
          const eta = computeTransportEta({ departure: new Date(trip.departure).toISOString(), stops: trip.stops, pickup: trip.stops.at(-1)?.id ?? "", fix: trip.position, now });
          position = `last position ${ago(age)}${eta.state === "no-signal" ? ", too old to estimate progress" : ""}`;
          const next = eta.timeline.find(stop => !stop.passed && stop.delay !== null);
          if (next && next.delay !== null) behind = next.delay > 1 ? ` · about ${plural(next.delay, "minute")} behind the timetable by that position`
            : next.delay < -1 ? ` · about ${plural(-next.delay, "minute")} ahead of the timetable by that position` : " · on the timetable by that position";
        }
        running.push({ title, detail: `${open.length ? `Delayed: ${open.map(item => kindLabel(item.kind)).join(", ")} reported` : "Running"} · ${departs}${start} · ${position}${behind}`,
          href, tone: open.length || !trip.position ? "attention" : "ok" });
      } else if (trip.state === "scheduled") {
        const passed = minutesBetween(trip.departure, now);
        waiting.push({ title, detail: passed > 0 ? `Not started · ${departs}, ${plural(passed, "minute")} ago · no start recorded` : `Not started yet · ${departs}`,
          href, tone: passed > 0 ? "attention" : "info" });
      } else {
        finished.push({ title, detail: trip.state === "completed" ? `Completed · ${departs}${start} · ended ${ist(trip.ended_at!)}` : `Cancelled · ${departs}`,
          href, tone: trip.state === "completed" ? "ok" : "attention" });
      }
    }
    const late = waiting.filter(item => item.tone === "attention").length;
    const openCount = incidents.filter(item => item.tone === "attention").length;
    return {
      summary: `${dayLabel(day)}: ${plural(trips.length, "trip")}, ${running.length} running, ${waiting.length} not started${late ? ` (${late} past departure)` : ""}, ${finished.length} finished; ${plural(openCount, "open disruption")}.`,
      sections: [
        { heading: "Running now", items: running, empty: "No trip is running." },
        { heading: "Not started", items: waiting, empty: "Every trip of this day has started or ended." },
        { heading: "Completed or cancelled", items: finished, empty: "No trip has finished yet." },
        { heading: "Disruptions on these trips", items: incidents, empty: "No disruption was reported on these trips." },
      ],
      sources: ["Trip records", "Accepted bus positions", "Transport disruption records"],
      assumptions: [
        "Only recorded starts, ends, positions and disruptions are used; a trip with no position has an unknown location.",
        "Behind or ahead of the timetable is estimated from the last accepted position only while it is under 90 seconds old.",
        "A start more than 5 minutes after the departure time counts as late. Times are India Standard Time.",
      ],
    };
  },
});

// ---- AGCP-003 Delay communication ----
const delayInput = z.object({
  incident: uuid, update_in: count(5, 120).default(15), waiting: z.enum(["wait_at_stop", "await_staff"]).default("await_staff"),
}).strict();

/** AGCP-003: rider update wording for one open, recorded disruption, from the approved templates. Never sends. Read-only. */
export const delayCommunication = defineAgent<z.infer<typeof delayInput>>({
  id: "aura.campus.delay-communication", registryId: "AGCP-003", area: "campus", version: 1,
  label: "Delay communication", description: "Draft the next rider update for an open, recorded bus disruption in English and Kannada. Nothing is sent.",
  roles: ["transport"], generation: "deterministic",
  input: delayInput,
  fields: [
    { name: "incident", label: "Open disruption", type: "select", required: true, options: incidentOptions },
    { name: "update_in", label: "Promise the next update in (minutes)", type: "number", min: 5, max: 120, hint: "Default 15 minutes." },
    { name: "waiting", label: "Instruction for riders waiting at stops", type: "select",
      options: [{ value: "await_staff", label: "Follow transport staff directions" }, { value: "wait_at_stop", label: "Wait at their stop" }] },
  ],
  tools: [disruptionsTool], maxToolCalls: 1,
  async authorize(scope, input) {
    if (!(await officeDisruptions(scope)).events.some(event => event.id === input.incident)) throw unavailable();
  },
  async prepare({ call, query, now }, input) {
    const event = (await call(disruptionsTool)).events.find(item => item.id === input.incident);
    if (!event) throw unavailable();
    if (event.state !== "open") throw new WorkflowError("This disruption is closed. Only an open, recorded disruption can be drafted.");
    const updateBy = new Date(now.getTime() + input.update_in * 60_000).toISOString();
    const waitingAction = event.kind === "trip_cancelled" ? "await_staff" : input.waiting;
    const render = (locale: "en" | "kn", audience: "waiting" | "aboard") => {
      try {
        return renderDisruption({ kind: event.kind, stage: "update", locale, audience, vehicle: event.vehicle, nearestStop: event.location,
          now: now.toISOString(), clock: { kind: "update", updateBy }, action: { kind: audience === "waiting" ? waitingAction : "await_staff" } }).body;
      } catch {
        throw new WorkflowError("This disruption's bus or stop name cannot be used in rider wording. Use the incident panel in Transport.");
      }
    };
    const body = [
      `Riders waiting at stops (English): ${render("en", "waiting")}`, `Riders on the bus (English): ${render("en", "aboard")}`,
      `Riders waiting at stops (Kannada): ${render("kn", "waiting")}`, `Riders on the bus (Kannada): ${render("kn", "aboard")}`,
    ].join("\n\n");
    const href = `/transport?${query}`;
    return {
      summary: `Draft update for riders of ${event.vehicle} near ${event.location} (${kindLabel(event.kind)}), promising the next update by ${ist(updateBy)} IST. Nothing has been sent.`,
      sections: [
        { heading: "Recorded disruption", items: [{ title: `${event.vehicle} near ${event.location}`,
          detail: `${kindLabel(event.kind)} · open for ${plural(event.age, "minute")}${event.overdue ? " · the promised rider update is overdue" : ""}`,
          href, tone: event.overdue ? "attention" : "info" }] },
        { heading: "Rider notices so far", empty: "No rider notice has been published for this disruption yet.",
          items: event.history.map(notice => ({ title: `Notice ${notice.sequence}: ${stageLabels[notice.stage] ?? "notice"}`,
            detail: `Published ${formatDateTime(notice.at)} · read by ${notice.read} of ${plural(Number(notice.receipts), "rider")}` })) },
        { heading: "Sending it", items: [{ title: "Publish from the incident panel in Transport",
          detail: "AURA only prepares this wording. A transport officer reviews it and publishes the update to the affected riders.", href }] },
      ],
      draft: { title: `Rider update: ${event.vehicle} near ${event.location}`, body },
      sources: ["Transport disruption records", "Rider notice history (counts only)"],
      assumptions: [`The next update is promised ${plural(input.update_in, "minute")} from now, by ${ist(updateBy)} IST.`,
        "Wording comes from the approved rider notice templates; riders already on the bus are told to follow staff directions."],
    };
  },
});

// ---- AGCP-004 ETA analysis ----
const etaInput = z.object({ days: count(1, 7).default(7), route: uuid.optional() }).strict();
const ARRIVAL_METERS = 150, HORIZON_MINUTES = 30;
type Measure = { route: string; stop: string; error: number };

/** Replays the rider estimate from every accepted position before a recorded arrival and measures it against that arrival. */
export function replayTrackEstimates(track: OfficeTrack) {
  const departure = new Date(track.departure).toISOString(), start = Date.parse(departure);
  const estimates: Measure[] = [], timetable: Measure[] = [];
  const route = `${track.code} ${track.route}`;
  for (const [index, stop] of track.stops.entries()) {
    // A stop still waiting for its position (bus-list routes) has no arrival to measure.
    if (index === 0 || stop.lat === null || stop.lon === null) continue;
    const { lat, lon } = stop;
    const arrival = track.positions.find(p => distanceMeters(p.lat, p.lon, lat, lon) <= ARRIVAL_METERS);
    if (!arrival) continue;
    const actual = Date.parse(arrival.observedAt);
    const before = estimates.length;
    for (const fix of track.positions) {
      const at = Date.parse(fix.observedAt);
      if (at >= actual || at < actual - HORIZON_MINUTES * 60_000) continue;
      const entry = computeTransportEta({ departure, stops: track.stops, pickup: stop.id, fix, now: new Date(at) }).timeline[index];
      if (entry.expected && !entry.passed) estimates.push({ route, stop: stop.label, error: (Date.parse(entry.expected) - actual) / 60_000 });
    }
    // The timetable baseline is measured on the same arrivals as the estimates, so the two compare like with like.
    if (estimates.length > before) timetable.push({ route, stop: stop.label, error: (start + stop.offset * 60_000 - actual) / 60_000 });
  }
  return { estimates, timetable };
}
const measure = (errors: number[]) => ({
  n: errors.length, mae: errors.reduce((sum, e) => sum + Math.abs(e), 0) / Math.max(1, errors.length),
  bias: errors.reduce((sum, e) => sum + e, 0) / Math.max(1, errors.length),
  within2: percent(errors.filter(e => Math.abs(e) <= 2).length, errors.length), within5: percent(errors.filter(e => Math.abs(e) <= 5).length, errors.length),
});
const lean = (bias: number) => Math.abs(bias) < 0.05 ? "no lean either way"
  : bias < 0 ? `buses arrived ${one(-bias)} min later than estimated on average` : `buses arrived ${one(bias)} min earlier than estimated on average`;

/** AGCP-004: estimate error per route and stop, replayed from recorded positions against recorded arrivals. Read-only. */
export const etaAnalysis = defineAgent<z.infer<typeof etaInput>>({
  id: "aura.campus.eta-analysis", registryId: "AGCP-004", area: "campus", version: 1,
  label: "Arrival estimate accuracy", description: "Measure how far rider arrival estimates were from recorded arrivals, by route and stop.",
  roles: ["transport"], generation: "deterministic",
  input: etaInput,
  fields: [{ name: "days", label: "Days of trips to check", type: "number", min: 1, max: 7, hint: "Bus positions are kept for 7 days (default 7)." }, routeField(false)],
  tools: [tracksTool, feedbackTool], maxToolCalls: 2,
  authorize: (scope, input) => ownRoute(scope, input.route),
  async prepare({ call, query }, input) {
    const [tracks, feedback] = await Promise.all([call(tracksTool, { days: input.days, route: input.route }), call(feedbackTool)]);
    const replays = tracks.map(replayTrackEstimates);
    const estimates = replays.flatMap(r => r.estimates), timetable = replays.flatMap(r => r.timetable);
    const measured = replays.filter(r => r.estimates.length).length;
    const overall = measure(estimates.map(e => e.error));
    const routes = [...new Set(estimates.map(e => e.route))].sort();
    const stops = [...new Set(estimates.map(e => `${e.route}\n${e.stop}`))].map(key => {
      const [route, stop] = key.split("\n");
      return { route, stop, ...measure(estimates.filter(e => e.route === route && e.stop === stop).map(e => e.error)) };
    }).sort((a, b) => b.mae - a.mae || b.n - a.n || a.stop.localeCompare(b.stop)).slice(0, 5);
    const labels = new Set(tracks.map(track => track.route));
    const opinions = feedback.filter(row => !input.route || labels.has(row.route));
    const byRoute = [...new Set(opinions.map(row => row.route))].sort().slice(0, 20).map(route => {
      const rows = opinions.filter(row => row.route === route);
      return { title: route, detail: `${rows.filter(row => row.accurate).length} of ${plural(rows.length, "rider")} said the estimate was accurate` };
    });
    const href = `/transport?${query}`;
    return {
      summary: estimates.length
        ? `${plural(estimates.length, "replayed estimate")} over ${plural(measured, "trip")}: off by ${one(overall.mae)} min on average, ${overall.within2}% within 2 minutes and ${overall.within5}% within 5 minutes.`
        : "No trip in this period has enough position records to measure arrival estimates.",
      sections: [
        { heading: "By route", empty: "Nothing to measure in this period.",
          items: routes.slice(0, 40).map(route => {
            const m = measure(estimates.filter(e => e.route === route).map(e => e.error));
            const base = measure(timetable.filter(e => e.route === route).map(e => e.error));
            return { title: route, href, tone: m.within5 < 80 ? "attention" as const : "ok" as const,
              detail: `${plural(m.n, "estimate")} · off by ${one(m.mae)} min on average · ${lean(m.bias)} · ${m.within2}% within 2 min · ${m.within5}% within 5 min · the timetable alone was off by ${one(base.mae)} min` };
          }) },
        { heading: "Stops with the largest errors", empty: "Nothing to measure in this period.",
          items: stops.map(s => ({ title: `${s.route} · ${s.stop}`, detail: `Off by ${one(s.mae)} min on average over ${plural(s.n, "estimate")} · ${lean(s.bias)}`,
            tone: s.mae > 5 ? "attention" as const : "info" as const })) },
        { heading: "Rider timing feedback", items: byRoute, empty: "No rider has sent timing feedback for these routes." },
      ],
      sources: ["Accepted bus positions", "Route stop lists", "Trip records", "Rider timing feedback"],
      assumptions: [
        `A stop's arrival is the first accepted position within ${ARRIVAL_METERS} m of it; stops with no such position are left out.`,
        `Each accepted position in the ${HORIZON_MINUTES} minutes before an arrival is replayed through the same estimate riders see.`,
        "Rejected or doubtful positions are left out. Bus positions are kept for 7 days.",
      ],
    };
  },
});

// ---- AGCP-005 Capacity monitoring ----
const capacityInput = z.object({ days: count(1, 60).default(14), route: uuid.optional(), threshold: count(50, 150).default(90) }).strict();

/** AGCP-005: aggregate boardings per trip against seats and permitted capacity. Counts only, never riders. Read-only. */
export const capacityMonitoring = defineAgent<z.infer<typeof capacityInput>>({
  id: "aura.campus.capacity-monitoring", registryId: "AGCP-005", area: "campus", version: 1,
  label: "Bus capacity", description: "Summarize how full trips ran against seats and permitted capacity, from boarding counts only.",
  roles: ["transport"], generation: "deterministic",
  input: capacityInput,
  fields: [
    { name: "days", label: "Days of trips", type: "number", min: 1, max: 60, hint: "Default 14." }, routeField(false),
    { name: "threshold", label: "Nearly full at (% of seats)", type: "number", min: 50, max: 150, hint: "Default 90. Above 100 counts standing riders." },
  ],
  tools: [tripLoadsTool], maxToolCalls: 1,
  authorize: (scope, input) => ownRoute(scope, input.route),
  async prepare({ call, query }, input) {
    const trips = await call(tripLoadsTool, { days: input.days, route: input.route });
    const counted = trips.filter(trip => trip.seats !== null);
    const load = (trip: (typeof trips)[number]) => trip.boarded / (trip.seats ?? 1);
    const full = counted.filter(trip => load(trip) * 100 >= input.threshold).sort((a, b) => load(b) - load(a) || b.day.localeCompare(a.day));
    const over = counted.filter(trip => trip.boarded > trip.seats!), beyond = trips.filter(trip => trip.capacity !== null && trip.boarded > trip.capacity);
    const href = `/transport?${query}`;
    const routes = [...new Set(trips.map(trip => `${trip.code} ${trip.route}`))].sort().slice(0, 40).map(route => {
      const group = counted.filter(trip => `${trip.code} ${trip.route}` === route);
      const seats = group.reduce((sum, trip) => sum + trip.seats!, 0), boarded = group.reduce((sum, trip) => sum + trip.boarded, 0);
      return { title: route, detail: `${plural(group.length, "trip")} · ${boarded} boardings in ${seats} seats (${percent(boarded, seats)}%) · highest ${Math.max(0, ...group.map(t => t.boarded))}`,
        tone: group.some(trip => trip.boarded > trip.seats!) ? "attention" as const : "ok" as const };
    });
    const peaks = [...new Set(counted.map(trip => trip.departure.slice(0, 2)))].sort().map(hour => {
      const group = counted.filter(trip => trip.departure.startsWith(hour));
      const seats = group.reduce((sum, trip) => sum + trip.seats!, 0), boarded = group.reduce((sum, trip) => sum + trip.boarded, 0);
      return { hour, trips: group.length, share: percent(boarded, seats), boarded, seats };
    }).sort((a, b) => b.share - a.share || a.hour.localeCompare(b.hour)).slice(0, 5);
    return {
      summary: `${plural(trips.length, "started trip")} in the last ${plural(input.days, "day")}: ${full.length} at or above ${input.threshold}% of seats, ${over.length} with more riders than seats, ${beyond.length ? beyond.length : "none"} above permitted capacity.`,
      sections: [
        { heading: `Trips at or above ${input.threshold}% of seats`, empty: "No trip reached this level.",
          items: full.slice(0, 20).map(trip => ({ title: `${trip.code} ${trip.route} · ${dayLabel(trip.day)} ${wallTime(trip.departure)}`,
            detail: `${trip.boarded} riders boarded for ${trip.seats} seats (${percent(trip.boarded, trip.seats!)}%), permitted capacity ${trip.capacity} · ${trip.vehicle}${trip.state === "active" ? " · still running" : ""}`,
            href, tone: trip.boarded > trip.seats! ? "attention" as const : "info" as const })) },
        { heading: "By route", items: routes, empty: "No started trip in this period." },
        { heading: "Busiest departure hours", empty: "No started trip in this period.",
          items: peaks.map(peak => ({ title: `${wallTime(`${peak.hour}:00`)} to ${wallTime(`${peak.hour}:59`)}`, detail: `${plural(peak.trips, "trip")} · ${peak.boarded} boardings in ${peak.seats} seats (${peak.share}%)` })) },
      ],
      sources: ["Trip records", "Boarding counts", "Bus seat and permitted capacity"],
      assumptions: [
        "Occupancy is the number of recorded boardings against the seats counted when the trip started; riders who did not scan are not counted.",
        trips.length > counted.length ? `${plural(trips.length - counted.length, "trip")} had no seat count recorded and are left out of the percentages.` : "Every trip had a seat count recorded.",
        "Only totals are shown; no individual rider is named.",
      ],
    };
  },
});

// ---- AGCP-006 Maintenance coordination ----
const maintenanceInput = z.object({ vehicle: uuid, summary: optionalText(180), service_interval: count(30, 365).default(90) }).strict();
const FAULT_DAYS = 60;

/** AGCP-006: open faults, unrecorded reported faults and buses due for service; saves one open maintenance record after confirmation. */
export const maintenanceCoordinationAgent = defineAgent<z.infer<typeof maintenanceInput>>({
  id: "aura.campus.maintenance-coordination", registryId: "AGCP-006", area: "campus", version: 1,
  label: "Maintenance coordination", description: "Check open faults, faults reported on trips with no repair record and buses due for service, and prepare a maintenance record for one bus.",
  roles: ["transport"], generation: "deterministic",
  input: maintenanceInput,
  fields: [
    { name: "vehicle", label: "Bus for a new maintenance record", type: "select", required: true, options: vehicleOptions },
    { name: "summary", label: "What needs checking", type: "text", max: 180, hint: "Leave empty to use the latest unrecorded fault or the service due." },
    { name: "service_interval", label: "Service due after (days)", type: "number", min: 30, max: 365, hint: "Default 90." },
  ],
  tools: [maintenanceTool], maxToolCalls: 1,
  async authorize(scope, input) {
    if (!(await vehicleOptions(scope)).some(option => option.value === input.vehicle)) throw unavailable();
  },
  async prepare({ call, query, now }, input) {
    const { vehicles, faults } = await call(maintenanceTool, { days: FAULT_DAYS });
    const chosen = vehicles.find(vehicle => vehicle.id === input.vehicle);
    if (!chosen) throw unavailable();
    const href = `/transport?${query}`;
    const today = istDay(now);
    const sinceService = (vehicle: (typeof vehicles)[number]) => vehicle.last_service === null ? null
      : Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${vehicle.last_service}T00:00:00Z`)) / 86_400_000);
    const due = vehicles.filter(vehicle => vehicle.active && (sinceService(vehicle) ?? Infinity) > input.service_interval);
    const unrecorded = faults.filter(fault => !fault.recorded);
    const open = vehicles.flatMap(vehicle => vehicle.open.map(record => ({ vehicle, record })));
    let proposal: string | null = null, reason = "";
    if (chosen.open.length) reason = `${chosen.label} already has an open maintenance record. Clear it in Transport after the repair instead of opening another.`;
    else if (input.summary) proposal = input.summary;
    else {
      const fault = unrecorded.find(item => item.vehicle_id === chosen.id);
      const days = sinceService(chosen);
      if (fault) proposal = `Check after a ${kindLabel(fault.kind)} reported near ${fault.location} on ${formatDate(fault.created_at)}.`;
      else if (due.some(vehicle => vehicle.id === chosen.id))
        proposal = days === null ? "Routine service check: no service is on record for this bus." : `Routine service check: last service was ${plural(days, "day")} ago.`;
      else reason = `Nothing is waiting for ${chosen.label}. Describe the fault to prepare a record.`;
    }
    if (proposal) proposal = proposal.slice(0, 180);
    return {
      summary: `${plural(open.length, "open maintenance record")}, ${plural(unrecorded.length, "reported fault")} with no repair record and ${plural(due.length, "bus", "buses")} due for service. ${proposal ? `Prepared a maintenance record for ${chosen.label}.` : "No new record is prepared."}`,
      sections: [
        { heading: "Open faults by bus", empty: "No bus has an open maintenance record.",
          items: open.slice(0, 40).map(({ vehicle, record }) => ({ title: `${vehicle.label}: ${record.summary}`,
            detail: `Open ${plural(Math.max(0, Math.floor(minutesBetween(record.recorded_at, now) / 1440)), "day")}${vehicle.upcoming ? ` · ${plural(vehicle.upcoming, "trip")} still to run, so clear the fault before it operates` : ""}`,
            href, tone: "attention" as const })) },
        { heading: "Faults reported on trips with no repair record", empty: `Every fault reported in the last ${FAULT_DAYS} days has a maintenance record.`,
          items: unrecorded.slice(0, 40).map(fault => ({ title: `${fault.vehicle}: ${kindLabel(fault.kind)} near ${fault.location}`,
            detail: `Reported ${formatDateTime(fault.created_at)} · no maintenance record opened for this bus since`, href, tone: "attention" as const })) },
        { heading: "Buses due for service", empty: `Every active bus had a recorded service in the last ${plural(input.service_interval, "day")}.`,
          items: due.slice(0, 40).map(vehicle => {
            const days = sinceService(vehicle);
            return { title: vehicle.label, detail: days === null ? "No service on record" : `Last service ${dayLabel(vehicle.last_service!)} (${plural(days, "day")} ago)`, tone: "info" as const };
          }) },
        { heading: "Proposed maintenance record", items: [proposal
          ? { title: chosen.label, detail: `Open a record: ${proposal}`, tone: "info" as const }
          : { title: chosen.label, detail: reason, tone: "ok" as const }] },
      ],
      ...(proposal ? { draft: { title: `Maintenance record for ${chosen.label}`, body: proposal } } : {}),
      sources: ["Vehicle maintenance records", "Transport disruption records", "Trip records"],
      assumptions: [
        `A bus is due for service when its last recorded service is more than ${plural(input.service_interval, "day")} old or none is recorded.`,
        `Faults are flat tyres, breakdowns, fuel issues and accidents reported on trips in the last ${FAULT_DAYS} days.`,
      ],
    };
  },
  write: {
    action: "maintenance_request", label: "Save as open maintenance record", resultHref: () => "/transport",
    effect: "Saves one open maintenance record for this bus in the transport office's history; inspecting, repairing and clearing the bus stay with transport staff.",
    domainService: "changeMaintenance",
    async run(scope, input, preview) {
      if (!preview.draft) throw new WorkflowError("This preview has no maintenance record to save.");
      const current = (await maintenanceCoordination(scope, FAULT_DAYS)).vehicles.find(vehicle => vehicle.id === input.vehicle);
      if (!current) throw unavailable();
      if (current.open.length) throw new WorkflowError("This bus already has an open maintenance record.");
      const ref = await changeMaintenance(scope, { operation: "maintenance-report", vehicle: input.vehicle, summary: preview.draft.body });
      if (!ref) throw unavailable();
      return { kind: "transport_maintenance", ref };
    },
  },
});

export const campusTransportAgents: CatalogAgent[] = [
  routePlanning, transportStatus, delayCommunication, etaAnalysis, capacityMonitoring, maintenanceCoordinationAgent,
];
