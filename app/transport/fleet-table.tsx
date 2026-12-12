import type {Scope} from "../../lib/scope";
import {officeFleetTable} from "../../lib/transport/campus-ops";

const shown=(iso:string)=>new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});

/** TO-001: every bus in one table with its seats, permitted riders, repairs, last service, trips still to run and boarding screens. */
export async function FleetTable({scope}:{scope:Scope}){
  const rows=await officeFleetTable(scope);
  if(!rows.length)return null;
  const inRepair=rows.filter(r=>r.open_repairs>0).length;
  return <section className="panel stack" aria-labelledby="fleet-table-title">
    <h2 id="fleet-table-title">Vehicles at a glance</h2>
    <p className="meta">{rows.filter(r=>r.active).length} in service{rows.some(r=>!r.active)?` · ${rows.filter(r=>!r.active).length} retired`:""}{inRepair?` · ${inRepair} with an open repair`:""}</p>
    <div className="table-scroll"><table className="standings">
      <thead><tr><th scope="col">Bus</th><th scope="col">Seats</th><th scope="col">Riders permitted</th><th scope="col">Status</th>
        <th scope="col">Open repairs</th><th scope="col">Last service</th><th scope="col">Trips to run</th><th scope="col">Boarding screens</th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.id}>
        <th scope="row">{r.label}</th><td>{r.seats??"Not added yet"}</td><td>{r.permitted??"Not added yet"}</td>
        <td><span className={!r.active?"tag":r.open_repairs?"tag tag-attention":"tag"}>{!r.active?"Retired":r.open_repairs?"Needs repair":"In service"}</span></td>
        <td>{r.open_repairs}</td><td>{r.last_service?shown(r.last_service):"None recorded"}</td><td>{r.upcoming}</td><td>{r.devices}</td>
      </tr>)}</tbody>
    </table></div>
  </section>;
}
