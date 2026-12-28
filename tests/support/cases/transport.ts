// Refusal cases for buses. A fictional simulated trip runs here; no live position is used and no provider is asked.
import { randomUUID } from "node:crypto";
import { fixtures as f } from "../../../scripts/fixtures";
import { day, newest, on, type Case, type World } from "../action-cases";

const bus = on("actions/transport.ts#transportAction"), draft = on("actions/route-setup.ts#routeDraftAction"), safety = on("actions/transport-safety.ts#transportSafetyAction"), list = on("actions/bus-list.ts#busListAction");
const pin = (operation: string, form: Case["form"], more: Partial<Case> = {}): Case => ({ ...on("actions/bus-list.ts#stopPinAction")(operation, "transport", form, { also: ["admin"], ...more }),
  call: (run, { institution, role, fields }) => run(institution, role, fields) });
const stay = async () => undefined;
const weekday = () => new Date(`${day(0)}T12:00:00Z`).getUTCDay() || 7;
const act = (world: World, who: string, fields: Record<string, string>) => world.send("actions/transport.ts#transportAction", who, who as "transport", fields);
const twoStops = "Refusal Gate | 12.25 | 76.62 | 0\nRefusal Circle | 12.26 | 76.61 | 12";
const lineStops = JSON.stringify([{ label: "Depot", lat: 12.25, lon: 76.62, offset: 0 }, { label: "Square", lat: 12.255, lon: 76.61, offset: 8 }]);
let minutes = 0;
/** A trip of the route in the wanted state, today. */
const aTrip = (key: string, state: string, vehicle: string, route: string) => async ({ q, id, who }: World) => {
  id[key] = randomUUID();
  const [schedule] = await q<{ id: string }>("INSERT INTO transport_schedule (institution_id,id,route_id,revision,vehicle_id,weekday,departure,service_id) VALUES ($1,gen_random_uuid(),$2,1,$3,$4,$5,gen_random_uuid()) RETURNING id", [f.institution, id[route], id[vehicle], weekday(), `0${3 + Number(vehicle.slice(-1))}:${10 + Math.floor(Math.random() * 49)}`]);
  await q(`INSERT INTO transport_trip (institution_id,id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,state,driver_id,created_by,started_at)
    VALUES ($1,$2,$3,$4,1,$5,$6::date,now()-interval '1 minute'*$10::int,'simulated',$7,$8,$9,CASE WHEN $7='active' THEN now()-interval '5 minutes' END)`, [f.institution, id[key], schedule.id, id[route], id[vehicle], day(0), state, state === "active" && key === "trip" ? who.driver.id : null, who.transport.id, 4 + minutes++]);
};

export const transportCases: Case[] = [
  // The route, the bus and the week
  bus("publish-stops", "transport", ({ id }) => ({ route: id.line, expected: "0", stopText: twoStops }), { first: async world => {
    Object.assign(process.env, { NEXUS_TRANSPORT_SIMULATION_ENABLED: "true", NEXUS_TRANSPORT_LIVE_ENABLED: "true", NEXUS_TRANSPORT_OVERSPEED_APPROVED: "true", NEXUS_TRANSPORT_LOCAL_TEST: "1", NEXUS_TRANSPORT_RIDER_BACKUP_ENABLED: "true" });
    await act(world, "transport", { operation: "create-route", code: "RT1", title: "Refusal line", direction: "inbound" });
    await newest("transport_route", "line", "code='RT1'")(world);
  }, keep: async world => { world.id.gate = (await world.q<{ stop_id: string }>("SELECT stop_id FROM transport_route_stop WHERE route_id=$1 ORDER BY stop_order LIMIT 1", [world.id.line]))[0].stop_id; } }),
  bus("create-vehicle", "transport", { title: "Refusal bus 1", seats: "40", capacity: "40" }, { makes: true, keep: async world => {
    await newest("transport_vehicle", "bus1", "label='Refusal bus 1'")(world);
    for (const n of ["2", "3"]) { await act(world, "transport", { operation: "create-vehicle", title: `Refusal bus ${n}`, seats: "40", capacity: "40" }); await newest("transport_vehicle", `bus${n}`, `label='Refusal bus ${n}'`)(world); }
  } }),
  bus("create-schedule", "transport", ({ id }) => ({ route: id.line, vehicle: id.bus1, weekday: String(weekday()), departure: "23:50" }), { keep: newest("transport_schedule", "schedule", "departure='23:50'") }),
  bus("lock-route", "transport", ({ id }) => ({ route: id.line, locked: "true" }), {}),
  bus("student-choice", "student", ({ id }) => ({ route: id.line, stop: id.gate }), { keep: stay }),
  bus("create-week-trips", "transport", {}, { makes: true }),
  bus("automatic-trips", "transport", { on: "true" }, { makes: true }),
  bus("create-trip", "transport", ({ id }) => ({ schedule: id.schedule, day: day(7), mode: "simulated" }), { keep: newest("transport_trip", "later", "service_on=current_date+7 OR true") }),
  bus("assign-driver", "transport", ({ id, who }) => ({ trip: id.later, driver: who.driver.id }), {}),
  bus("retire-schedule", "transport", ({ id }) => ({ schedule: id.schedule, trips: "cancel" })),
  bus("cancel-holiday-trips", "transport", ({ id }) => ({ entry: id.holiday }), { first: async ({ q, id, who }) => {
    id.holiday = randomUUID();
    await q("INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) VALUES ($1,$2,'Refusal holiday','holiday',$3,$3,$4)", [f.institution, id.holiday, day(7), who.admin.id]);
    await q("UPDATE transport_trip SET mode='live' WHERE id=$1", [id.later]);
  }, keep: stay }),
  bus("tell-buses-back", "transport", {}, { makes: true, first: async ({ q, id }) => {
    await q("UPDATE calendar_entry SET withdrawn_at=now() WHERE id=$1", [id.holiday]);
    const [old] = await q<{ schedule_id: string; route_id: string; vehicle_id: string; revision: number }>("SELECT * FROM transport_trip WHERE id=$1", [id.later]);
    const [again] = await q<{ id: string }>("INSERT INTO transport_schedule (institution_id,id,route_id,revision,vehicle_id,weekday,departure,service_id) SELECT institution_id,gen_random_uuid(),route_id,revision,vehicle_id,weekday,'22:10',gen_random_uuid() FROM transport_schedule WHERE id=$1 RETURNING id", [old.schedule_id]);
    await q("INSERT INTO transport_trip (institution_id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,state,made_automatically,holiday_entry_id) SELECT institution_id,$2,route_id,revision,vehicle_id,service_on,scheduled_departure_at+interval '1 hour','live','scheduled',true,$3 FROM transport_trip WHERE id=$1", [id.later, again.id, id.holiday]);
  } }),
  bus("driver-phone", "transport", ({ who }) => ({ driver: who.driver.id, phone: "+919000011111" })),
  bus("assign-route-teacher", "transport", ({ id, who }) => ({ route: id.line, faculty: who.faculty.id })),
  bus("start-trip", "transport", ({ id }) => ({ trip: id.ready }), { also: ["driver"], first: aTrip("ready", "scheduled", "bus2", "line") }),
  // A trip that is running
  bus("simulated-position", "transport", ({ id }) => ({ trip: id.trip, lat: "12.25", lon: "76.62", speed: "20" }), { first: async world => {
    await aTrip("trip", "active", "bus1", "line")(world);
    await world.q("INSERT INTO transport_trip_rider (institution_id,trip_id,student_id,route_id,revision,stop_id) VALUES ($1,$2,$3,$4,1,$5)", [f.institution, world.id.trip, world.who.student.id, world.id.line, world.id.gate]);
    await world.q("UPDATE transport_trip SET seats_at_start=40 WHERE id=$1", [world.id.trip]);
  }, keep: stay }),
  bus("record-count", "transport", ({ id }) => ({ trip: id.trip, count: "12" }), { also: ["driver"], keep: newest("transport_occupancy", "count") }),
  bus("correct-count", "transport", ({ id }) => ({ trip: id.trip, count: "13", previous: id.count, reason: "Miscounted" }), { also: ["driver"] }),
  bus("record-stop-event", "transport", ({ id }) => ({ trip: id.trip, stop: id.gate, kind: "arrival" }), { also: ["driver"] }),
  bus("issue-boarding-device", "transport", ({ id }) => ({ vehicle: id.bus1, label: "Door tablet" }), { keep: newest("transport_boarding_device", "tablet") }),
  bus("revoke-boarding-device", "transport", ({ id }) => ({ device: id.tablet })),
  bus("issue-boarding-sticker", "transport", ({ id }) => ({ vehicle: id.bus1 })),
  bus("board-bus", "student", ({ id }) => ({ boardingCode: id.sticker }), { others: ["student2"], first: async world => {
    const made = await act(world, "transport", { operation: "issue-boarding-sticker", vehicle: world.id.bus1 });
    world.id.sticker = /b1\.[A-Za-z0-9_-]+/.exec(JSON.stringify(made))?.[0] ?? "";
  }, keep: stay }),
  bus("eta-feedback", "student", ({ id }) => ({ trip: id.trip, accurate: "yes", comment: "On time" }), { others: ["student2"] }),
  bus("backup-consent", "student", ({ id }) => ({ trip: id.trip, enabled: "true" }), { others: ["student2"] }),
  bus("bus-sos", "student", ({ id }) => ({ trip: id.trip }), { others: ["student2"] }),
  bus("report-lost-item", "student", ({ id }) => ({ trip: id.trip, category: "bag", details: "A blue bag" }), { others: ["student2"], keep: newest("transport_lost_item", "lost") }),
  bus("record-found-item", "transport", ({ id }) => ({ trip: id.trip, category: "bag", details: "A blue bag" }), { keep: newest("transport_lost_item", "foundItem", "kind='found'") }),
  bus("resolve-lost-item", "transport", ({ id }) => ({ lost: id.lost, found: id.foundItem })),
  bus("report-bus", "student", ({ id }) => ({ trip: id.trip, summary: "Tyre", body: "Slow puncture" }), { others: ["student2"] }),
  bus("driver-send-message", "transport", ({ id }) => ({ trip: id.trip, kind: "diversion", bodyEn: "Use the ring road", bodyKn: "Use the ring road" })),
  bus("open-disruption", "transport", ({ id }) => ({ trip: id.trip, stop: id.gate, kind: "accident_no_injuries", clock: "update", when: `${day(1)}T10:00`, action: "wait_at_stop" }), { keep: newest("transport_disruption", "incident") }),
  bus("read-disruption", "student", ({ id }) => ({ incident: id.incident, sequence: "1" }), { others: ["student2"] }),
  bus("accident-response", "student", ({ id }) => ({ incident: id.incident, response: "safe" }), { others: ["student2"] }),
  bus("replacement-trip", "transport", ({ id }) => ({ incident: id.incident, replacement: `${id.spare}:${id.gate2}`, officeConfirmed: "on" }), { first: async world => {
    await act(world, "transport", { operation: "create-route", code: "RT2", title: "Refusal second line", direction: "inbound" });
    await newest("transport_route", "line2", "code='RT2'")(world);
    await act(world, "transport", { operation: "publish-stops", route: world.id.line2, expected: "0", stopText: twoStops });
    world.id.gate2 = (await world.q<{ stop_id: string }>("SELECT stop_id FROM transport_route_stop WHERE route_id=$1 ORDER BY stop_order LIMIT 1", [world.id.line2]))[0].stop_id;
    await aTrip("spare", "active", "bus3", "line2")(world);
    await world.q("UPDATE transport_trip SET seats_at_start=40 WHERE id=$1", [world.id.spare]);
  } }),
  bus("publish-disruption", "transport", ({ id }) => ({ incident: id.incident, expected: "1", stage: "update", clock: "update", when: `${day(1)}T11:00`, action: "await_staff" })),
  bus("complete-trip", "transport", ({ id }) => ({ trip: id.trip }), { also: ["driver"] }),
  // The office
  bus("issue-pass", "transport", ({ who }) => ({ student: who.student.id, from: day(0), to: day(60) }), { keep: newest("transport_pass", "pass") }),
  bus("revoke-pass", "transport", ({ id }) => ({ pass: id.pass })),
  bus("fee-status", "transport", ({ who }) => ({ student: who.student.id, status: "paid" })),
  bus("speed-policy", "transport", { limit: "50", enabled: "on" }, { makes: true }),
  bus("maintenance-report", "transport", ({ id }) => ({ vehicle: id.bus2, summary: "Brake check" }), { keep: newest("transport_maintenance", "repairs") }),
  bus("maintenance-clear", "transport", ({ id }) => ({ maintenance: id.repairs, day: day(0), note: "New pads" })),
  bus("driver-document-expiry", "transport", ({ id, who }) => ({ vehicle: id.bus1, driver: who.driver.id, kind: "licence", expiry: day(200) })),
  bus("bind-driver-phone", "transport", ({ id, who }) => ({ vehicle: id.bus2, driver: who.driver.id, primaryPin: "4821" }), { keep: newest("transport_driver_phone", "driverPhone") }),
  bus("revoke-driver-phone", "transport", ({ id }) => ({ device: id.driverPhone })),
  bus("driver-office-contact", "transport", { phone: "+919000022222" }, { makes: true }),
  bus("driver-decide-leave", "transport", ({ id }) => ({ request: id.driverLeave, decision: "approved" }), { first: async ({ q, id, who }) => {
    id.driverLeave = randomUUID();
    await q("INSERT INTO transport_driver_leave (institution_id,id,vehicle_id,driver_id,day,kind) VALUES ($1,$2,$3,$4,$5,'leave')", [f.institution, id.driverLeave, id.bus1, who.driver.id, day(5)]);
  } }),
  bus("issue-device", "transport", ({ id }) => ({ vehicle: id.bus1, label: "Tracker", protocol: "stock" }), { keep: newest("transport_device", "device") }),
  bus("revoke-device", "transport", ({ id }) => ({ device: id.device })),
  bus("purge-history", "transport", {}, { makes: true, first: async ({ q, id }) => { await q("INSERT INTO transport_position (institution_id,trip_id,vehicle_id,source,observed_at,received_at,latitude,longitude) VALUES ($1,$2,$3,'simulated',now()-interval '30 days',now()-interval '30 days',12.2,76.6)", [f.institution, id.trip, id.bus1]); } }),
  bus("save-transport-prefs", "student", { arrivalReminders: "on", phoneAlerts: "on", locale: "en" }, { makes: true }),
  // Setting a route up and the bus list
  draft("publish-route-draft", "transport", ({ id }) => ({ route: id.route, draft: id.draftRevision }), { first: async world => {
    await world.send("actions/route-setup.ts#routeDraftAction", "transport", "transport", { operation: "save-route-draft", route: world.id.route, after: "0", stops: lineStops });
    world.id.draftRevision = String((await world.q<{ revision: number }>("SELECT revision FROM transport_route_revision WHERE route_id=$1 AND published_at IS NULL ORDER BY revision DESC LIMIT 1", [world.id.route]))[0].revision);
  } }),
  draft("discard-route-draft", "transport", ({ id }) => ({ route: id.route, draft: id.draftRevision })),
  safety("decline-guidance", "principal", ({ id }) => ({ guidance: id.guidance })),
  safety("save-crew", "transport", ({ id, who }) => ({ trip: id.later2, driver: who.driver.id, conductor: "" }), { first: aTrip("later2", "scheduled", "bus3", "line") }),
  list("mark-changes-seen", "transport", {}, { also: ["admin"], makes: true, first: async ({ q }) => { await q("UPDATE transport_bus_change SET seen_at=NULL"); } }),
  pin("confirm", ({ id }) => ({ route: id.busRoute, stop: id.routeStop }), { first: async ({ q, id }) => { await q("UPDATE transport_route_stop SET lat=12.25,lon=76.62,placed_by='rider',placed_at=now(),confirmed=false WHERE route_id=$1 AND stop_id=$2", [id.busRoute, id.routeStop]); id.routeStop2 = (await q<{ stop_id: string }>("SELECT stop_id FROM transport_route_stop WHERE route_id=$1 AND stop_id<>$2 LIMIT 1", [id.busRoute, id.routeStop]))[0].stop_id; } }),
  pin("clear", ({ id }) => ({ route: id.busRoute, stop: id.routeStop })),
  pin("move", ({ id }) => ({ route: id.busRoute, stop: id.routeStop, direction: "down" })),
  pin("join", ({ id }) => ({ route: id.busRoute, stop: id.routeStop, into: id.routeStop2 })),
  on("actions/calendar-feed.ts#calendarFeedAction")("stop", "student", {}, { makes: true, also: ["faculty", "hod", "principal", "admin", "transport", "driver"], first: async ({ send }) => { await send("actions/calendar-feed.ts#calendarFeedAction", "student", "student", { operation: "create" }); } }),
];
