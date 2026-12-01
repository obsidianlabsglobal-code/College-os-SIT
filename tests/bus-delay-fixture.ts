import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { openCase } from "../lib/cases";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { changeTransportTrip } from "../lib/transport/trips";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";
import { fixtures as f, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

// A fictional inbound trip on a Wednesday with two of Riya Rao's Section A classes that morning (05:00 and 06:00 IST).
// `board` and `disrupt` add the evidence; `clear` removes everything this fixture created.
export async function busDelayFixture(owner: Pool, day = "2027-03-03") {
  const tag = randomUUID().slice(0, 8), code = `DELAY-${tag}`, title = `Fixture delay bus ${tag}`;
  const ids = { room: randomUUID(), first: randomUUID(), second: randomUUID() };
  const gate = await grantFakeTransportOffice(owner);
  const office: Scope = { institution: f.institution, role: "transport", account: gate.account };
  const id = async (alias: string) => (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  const student: Scope = { institution: f.institution, role: "student", account: await id("student") };
  const faculty: Scope = { institution: f.institution, role: "faculty", account: await id("faculty") };
  let trip = "", caseId = "", incidentId = "";
  const saved = process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED;
  process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED = "true";
  try {
    const route = await changeTransportCatalog(office, { operation: "create-route", code, title, direction: "inbound" });
    await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0, stops: fictionalTransportRoutes[0].stops });
    const vehicle = await changeTransportCatalog(office, { operation: "create-vehicle", title, seats: 36, capacity: 40 });
    const schedule = await changeTransportCatalog(office, { operation: "create-schedule", route, vehicle, weekday: 3, departure: "04:00" });
    trip = await changeTransportTrip(office, { operation: "create-trip", schedule, day, mode: "simulated" });
  } finally {
    if (saved === undefined) delete process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED; else process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED = saved;
  }
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, ids.room, `Delay room ${tag}`]);
  for (const [sid, from, to] of [[ids.first, "05:00", "05:50"], [ids.second, "06:00", "06:50"]])
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange(($6::date+$7::time) AT TIME ZONE 'Asia/Kolkata',($6::date+$8::time) AT TIME ZONE 'Asia/Kolkata'),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [f.institution, sid, f.offering, faculty.account, ids.room, day, from, to]);
  const { rows: [t] } = await owner.query("SELECT route_id,revision FROM transport_trip WHERE institution_id=$1 AND id=$2", [f.institution, trip]);
  const { rows: [stop] } = await owner.query("SELECT stop_id FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 AND revision=$3 ORDER BY 1 LIMIT 1", [f.institution, t.route_id, t.revision]);
  // Released, so it never collides with another test's active rider row for the same student.
  await owner.query("INSERT INTO transport_trip_rider (institution_id,trip_id,student_id,route_id,revision,stop_id,released_at) VALUES ($1,$2,$3,$4,$5,$6,now())",
    [f.institution, trip, student.account, t.route_id, t.revision, stop.stop_id]);
  return {
    ids, student, faculty, office, trip, day, stop: String(stop.stop_id),
    board: () => owner.query("INSERT INTO transport_boarding (institution_id,trip_id,student_id,method) VALUES ($1,$2,$3,'sticker')", [f.institution, trip, student.account]),
    async historicalTrip() {
      await owner.query("UPDATE transport_trip SET state='active',started_at=scheduled_departure_at WHERE institution_id=$1 AND id=$2", [f.institution, trip]);
      await owner.query("UPDATE transport_trip_rider SET released_at=NULL WHERE institution_id=$1 AND trip_id=$2", [f.institution, trip]);
    },
    boardAt: (when: string) => owner.query("INSERT INTO transport_boarding (institution_id,trip_id,student_id,method,boarded_at) VALUES ($1,$2,$3,'sticker',$4)", [f.institution, trip, student.account, when]),
    async campusArrival(when: string) {
      await owner.query(`INSERT INTO transport_stop_event
        (institution_id,trip_id,route_id,revision,stop_id,event_kind,recorded_by,recorded_at)
        SELECT x.institution_id,$2,x.route_id,x.revision,x.stop_id,'arrival',$3,$4 FROM transport_route_stop x
        WHERE (x.institution_id,x.route_id,x.revision)=($1,$5,$6) ORDER BY x.stop_order DESC LIMIT 1
        ON CONFLICT (institution_id,trip_id,stop_id,event_kind) DO UPDATE SET recorded_at=EXCLUDED.recorded_at`,
      [f.institution, trip, office.account, when, t.route_id, t.revision]);
    },
    async disrupt() {
      caseId = await openCase(student, { kind: "transport_incident", title: `Delay ${tag}`, body: "Fictional" });
      const entry = await owner.query<{id:string}>(`INSERT INTO transport_disruption (institution_id,trip_id,route_id,revision,stop_id,case_id,kind,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,'heavy_traffic',$7) RETURNING id`, [f.institution, trip, t.route_id, t.revision, stop.stop_id, caseId, office.account]);
      incidentId = entry.rows[0].id;
      return incidentId;
    },
    async noticeAt(when: string, audience: "aboard" | "waiting" = "aboard", delay: number | null = 35, eta = `${day}T05:35:00+05:30`) {
      await owner.query(`INSERT INTO transport_disruption_notice
        (institution_id,disruption_id,sequence,stage,body_en,body_kn,aboard_en,aboard_kn,published_by,published_at,delay_minutes,delayed_eta)
        VALUES ($1,$2,1,'initial','Fictional','Fictional','Fictional','Fictional',$3,$4,$5,$6)`, [f.institution, incidentId, office.account, when, delay, delay===null?null:eta]);
      await owner.query(`INSERT INTO transport_disruption_receipt
        (institution_id,disruption_id,notice_sequence,student_id,locale,audience) VALUES ($1,$2,1,$3,'en',$4)`,
        [f.institution, incidentId, student.account, audience]);
    },
    async clear() {
      await owner.query("DELETE FROM class_bus_delay_excuse WHERE institution_id=$1 AND trip_id=$2", [f.institution, trip]);
      await owner.query("DELETE FROM transport_disruption_receipt WHERE institution_id=$1 AND disruption_id IN (SELECT id FROM transport_disruption WHERE institution_id=$1 AND trip_id=$2)", [f.institution, trip]);
      await owner.query("DELETE FROM transport_disruption_notice WHERE institution_id=$1 AND disruption_id IN (SELECT id FROM transport_disruption WHERE institution_id=$1 AND trip_id=$2)", [f.institution, trip]);
      await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2)", [f.institution, [ids.first, ids.second]]);
      await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2)", [f.institution, [ids.first, ids.second]]);
      for (const table of ["transport_stop_event", "transport_disruption", "transport_boarding", "transport_trip_rider"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=$2`, [f.institution, trip]);
      if (caseId) await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2", [f.institution, caseId]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2", [f.institution, trip]);
      await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [f.institution, [ids.first, ids.second]]);
      await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, ids.room]);
      await clearTransportFixture(owner, [code], [title], gate);
    },
  };
}
