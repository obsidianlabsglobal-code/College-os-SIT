import { notFound } from "next/navigation";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { fleetGps } from "../../../lib/transport/gps-check";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { localeDateFormat } from "../../../lib/locale-format";
import { FreshnessBars, OpsEmpty } from "../../experience/transport-ops";
import { officeClock } from "../../../lib/transport/ops-overview";

const clock = localeDateFormat({dateStyle:"medium",timeStyle:"medium",timeZone:"Asia/Kolkata"});
const statusText = { "no device":"No GPS phone bound", "off duty":"No active live trip", waiting:"Waiting for this trip's first ping", stale:"GPS signal stale", receiving:"GPS reaching College OS" };
export const metadata = { title: "Fleet GPS check" };

export default async function GpsCheck({searchParams}:{searchParams:Promise<{institution?:string;role?:string}>}) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const s = await scope(params.institution, params.role);
  if (s.role !== "transport") notFound();
  const buses = await fleetGps(s);
  const now = officeClock(), onTrip = buses.filter(b => b.on_trip);
  return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Fleet GPS check" parent={{href:`/transport?${workspaceQuery(s)}`,label:"Transport office"}}
      context="See when each bus last sent an accepted position. Simulated or rejected fixes are not counted." />
    <form action="/transport/gps-check" method="get">
      <input type="hidden" name="institution" value={s.institution}/><input type="hidden" name="role" value="transport"/>
      <button className="button" type="submit">Refresh GPS check</button>
    </form>
    <p className="meta">India Standard Time. No active trip means position updates are not accepted.</p>
    {onTrip.length > 0 && <section className="panel"><FreshnessBars title="Time since each bus on a live trip last reached College OS" now={now}
      buses={onTrip.map(b => ({ key: b.id, label: b.bus, received: b.status === "waiting" ? null : b.last_ping }))} /></section>}
    {!buses.length ? <div className="panel"><p>No active vehicles are configured.</p>
      <OpsEmpty href={`/transport/setup?${workspaceQuery(s)}`} action="Open the setup checklist">Add a bus, then bind a GPS phone to it.</OpsEmpty></div> :
      <ul className="items" aria-label="Fleet GPS status">{buses.map(b => <li key={b.id}>
        <strong>{b.bus}</strong> · {statusText[b.status]} · {b.devices} bound {b.devices===1?"phone":"phones"}
        <p>Last accepted ping: {b.last_ping ? `${clock.format(b.last_ping)} IST` : "None in the last seven days"}</p>
        {b.last_fix && <p className="meta">Position recorded: {clock.format(b.last_fix)} IST</p>}
      </li>)}</ul>}
  </Chrome>;
}
