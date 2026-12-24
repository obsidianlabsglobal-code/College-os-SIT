import { Pool } from "pg";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
export async function grantFakeTransportOffice(owner:Pool) {
  for(const v of [process.env.DATABASE_URL,process.env.MIGRATION_DATABASE_URL]) {
    if(!v || !["127.0.0.1","localhost"].includes(new URL(v).hostname)) throw Error("Local fixture required.");
  }
  const {rows:[{id:account}]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("replacement")]);
  const {rowCount}=await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'transport') ON CONFLICT DO NOTHING",[f.institution,account]);
  return {account,granted:Number(rowCount)>0};
}
export async function clearTransportFixture(owner:Pool,codes:string[],vehicleTitles:string[],office:{account:string;granted:boolean}) {
  const args=[f.institution,codes];
  const routes="SELECT id FROM transport_route WHERE institution_id=$1 AND code=ANY($2)";
  await owner.query(`DELETE FROM transport_choice WHERE institution_id=$1 AND route_id IN (${routes})`,args);
  await owner.query(`DELETE FROM transport_schedule WHERE institution_id=$1 AND route_id IN (${routes})`,args);
  await owner.query("UPDATE transport_route SET published_revision=NULL WHERE institution_id=$1 AND code=ANY($2)",args);
  for(const table of ["transport_route_stop","transport_route_revision","transport_stop"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND route_id IN (${routes})`,args);
  await owner.query("DELETE FROM transport_route WHERE institution_id=$1 AND code=ANY($2)",args);
  await owner.query("DELETE FROM transport_vehicle WHERE institution_id=$1 AND label=ANY($2)",[f.institution,vehicleTitles]);
  if(office.granted) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'",[f.institution,office.account]);
}

export function scheduledTransportTestPool() {
  const migration = new URL(process.env.MIGRATION_DATABASE_URL!);
  const worker = new URL(process.env.WORKER_DATABASE_URL!);
  if (!["127.0.0.1", "localhost"].includes(worker.hostname) ||
      worker.host !== migration.host || worker.pathname !== migration.pathname ||
      worker.username !== "nexus_worker" || worker.search || worker.hash) {
    throw new Error("Fictional loopback worker database required.");
  }
  return new Pool({ connectionString: worker.href });
}

/** Removes invented bus-list buses with everything made from them: routes (morning and evening), services, trips and vehicles. */
export async function clearBusListFixture(owner:Pool,codes:string[]) {
  const args=[f.institution,codes];
  const buses="SELECT id FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)", routes="SELECT id FROM transport_route WHERE institution_id=$1 AND code=ANY($2)";
  const trips=`SELECT id FROM transport_trip WHERE institution_id=$1 AND route_id IN (${routes})`;
  await owner.query(`DELETE FROM transport_replacement WHERE institution_id=$1 AND route_id IN (${routes})`,args);
  await owner.query(`WITH gone AS (DELETE FROM transport_disruption WHERE institution_id=$1 AND trip_id IN (${trips}) RETURNING case_id)
    SELECT case_id FROM gone`,args).then(({rows})=>owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2::uuid[])",[f.institution,rows.map(r=>r.case_id)]));
  for(const table of ["transport_stop_event","transport_trip_rider","transport_stop_forecast"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id IN (${trips})`,args);
  for(const table of ["transport_trip","transport_schedule","transport_choice"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND route_id IN (${routes})`,args);
  for(const table of ["transport_bus_rider","transport_bus_stop"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND bus_id IN (${buses})`,args);
  await owner.query("DELETE FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)",args);
  await owner.query("UPDATE transport_route SET published_revision=NULL WHERE institution_id=$1 AND code=ANY($2)",args);
  for(const table of ["transport_stop_mirror","transport_route_stop","transport_route_revision","transport_stop"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND route_id IN (${routes})`,args);
  await owner.query("DELETE FROM transport_route WHERE institution_id=$1 AND code=ANY($2)",args);
  await owner.query("DELETE FROM transport_vehicle WHERE institution_id=$1 AND label=ANY($2)",args);
}
