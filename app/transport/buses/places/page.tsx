import Link from "next/link";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { canManageBusList, officeStopPlaces } from "../../../../lib/transport/bus-list";
import { fitView, transportTileTemplate } from "../../../../lib/transport/route-setup";
import { Chrome } from "../../../chrome";
import { StopPins } from "../../../experience/stop-pins";
import { PageHeader } from "../../../page-header";

/** Stop places of the bus-list routes: stops with no place yet, and places a driver's or rider's phone saved, for the
 * office (admin or transport) to place, check and confirm. */
export default async function StopPlaces({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [p, user] = await Promise.all([searchParams, account()]);
  const s = await scope(p.institution, p.role);
  if (!canManageBusList(s)) notFound();
  const routes = await officeStopPlaces(s);
  if (!routes) notFound();
  const q = workspaceQuery(s);
  const route = routes.find(r => r.route === p.route) ?? routes.find(r => r.unplaced || r.unchecked) ?? routes[0] ?? null;
  const home = fitView(routes.flatMap(r => r.stops.flatMap(x => x.lat !== null && x.lon !== null ? [{ lat: x.lat, lon: x.lon }] : [])));
  return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Stop places" parent={{ href: `/transport/buses?${q}`, label: "Bus list" }}
      context="Place each stop on the map, and check the places phones saved. Changes reach riders and the running trip at once." />
    {!routes.length ? <section className="panel stack">
      <h2>No bus runs as a route yet</h2>
      <p>Get the buses ready for trips on the bus list page first.</p>
      <p><Link className="button secondary" href={`/transport/buses?${q}`}>Back to the bus list</Link></p>
    </section> : <nav className="panel stack" aria-labelledby="places-routes">
      <h2 id="places-routes">Choose a bus</h2>
      <ul className="items">{routes.map(r => <li key={r.route}>
        <Link href={`/transport/buses/places?${q}&route=${r.route}#stop-pins`} aria-current={r.route === route?.route ? "page" : undefined}>
          <strong>{r.bus} · {r.area}</strong></Link>
        <p className="meta">{r.stops.length} stops · {r.unplaced ? `${r.unplaced} with no place` : "all placed"}{r.unchecked ? ` · ${r.unchecked} to check` : ""}</p>
      </li>)}</ul>
    </nav>}
    {route && <StopPins key={route.route} institution={s.institution} role={s.role} route={{ id: route.route, code: route.bus, area: route.area }}
      stops={route.stops.map(x => ({ id: x.id, order: x.order, label: x.label, lat: x.lat, lon: x.lon, placedBy: x.placedBy, confirmed: x.confirmed }))}
      tiles={transportTileTemplate()} home={home} />}
  </Chrome>;
}
