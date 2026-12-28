import Link from "next/link";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { canManageBusList, officeStopPlaces, stopJoinPlan } from "../../../../lib/transport/bus-list";
import { joinLookAlikesAction } from "../../../actions/bus-list";
import { ActionForm } from "../../../forms";
import { twelveHour } from "../../../../lib/transport/bus-list-sheet";
import { fitView, transportTileTemplate } from "../../../../lib/transport/route-setup";
import { Chrome } from "../../../chrome";
import { StopPins } from "../../../experience/stop-pins";
import { PageHeader } from "../../../page-header";

export const metadata = { title: "Stop places" };

/** Stop places of the bus-list routes: stops with no place yet, and places a driver's or rider's phone saved, for the
 * office (admin or transport) to place, check and confirm. */
export default async function StopPlaces({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [p, user] = await Promise.all([searchParams, account()]);
  const s = await scope(p.institution, p.role);
  if (!canManageBusList(s)) notFound();
  const [routes, joins] = await Promise.all([officeStopPlaces(s), stopJoinPlan(s)]);
  if (!routes) notFound();
  const joinCount = (joins ?? []).reduce((n, r) => n + r.groups.reduce((m, g) => m + g.drop.length, 0), 0);
  const checks = (joins ?? []).flatMap(r => r.check.map(c => ({ ...c, bus: r.bus })));
  const q = workspaceQuery(s);
  const route = routes.find(r => r.route === p.route) ?? routes.find(r => r.unplaced || r.unchecked) ?? routes[0] ?? null;
  const home = fitView(routes.flatMap(r => r.stops.flatMap(x => x.lat !== null && x.lon !== null ? [{ lat: x.lat, lon: x.lon }] : [])));
  return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Stop places" parent={{ href: `/transport/buses?${q}`, label: "Bus list" }}
      context="Place each stop on the map, and check the places phones saved. A saved place reaches riders and the running trip at once; moving or joining stops changes the coming trips, morning and evening." />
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
    {(joinCount > 0 || checks.length > 0) && <section className="panel stack" aria-labelledby="stop-joins">
      <h2 id="stop-joins">Stops listed twice</h2>
      {joinCount > 0 ? <>
        <p>Riders typed some places under more than one name. These stops sit next to each other with the same pickup time, so they are one place.
          Joining keeps every rider and their time; the stop with more riders keeps its name. The driver then sees one stop.</p>
        <ul className="items">{(joins ?? []).flatMap(r => r.groups.map(g => <li key={g.keep.id}>
          <strong>{r.bus}: {g.keep.label}</strong>{g.time ? ` · ${twelveHour(Number(g.time.slice(0, 2)) * 60 + Number(g.time.slice(3, 5)))}` : ""} · {g.riders} {g.riders === 1 ? "rider" : "riders"}
          <p className="meta">Joins in: {g.drop.map(d => d.label).join("; ")}</p></li>))}</ul>
        <ActionForm action={joinLookAlikesAction} context={s} operation="join-look-alikes" label={`Join these ${joinCount} stops`} />
      </> : <p>No stop is listed twice with the same time.</p>}
      {checks.length > 0 && <>
        <h3>Check these by hand</h3>
        <p className="meta">Their names look alike, but their times differ, one name has an extra word, or other stops sit between them, so they may be two real stops.
          If one is the same place, move it next to the other, then use “Same place as” in the stop list below.</p>
        <ul className="items">{checks.map((c, i) => <li key={i}>{c.bus}: {c.a} and {c.b} · {c.why === "time" ? "different pickup times" : c.why === "name" ? "one name has an extra word" : "not next to each other"}</li>)}</ul>
      </>}
    </section>}
    {route && <StopPins key={route.route} institution={s.institution} role={s.role} route={{ id: route.route, code: route.bus, area: route.area }}
      stops={route.stops.map((x, n) => ({ id: x.id, order: n + 1, label: x.label, lat: x.lat, lon: x.lon, placedBy: x.placedBy, confirmed: x.confirmed, time: x.time, riders: x.riders }))}
      tiles={transportTileTemplate()} home={home} />}
  </Chrome>;
}
