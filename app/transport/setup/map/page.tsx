import Link from "next/link";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { transportCatalog } from "../../../../lib/transport/catalog";
import { fitView, transportTileTemplate } from "../../../../lib/transport/route-setup";
import { routeDrafts } from "../../../../lib/transport/route-setup-store";
import { routeDraftAction } from "../../../actions/route-setup";
import { Chrome } from "../../../chrome";
import { RouteMapEditor, type EditorStart } from "../../../experience/route-setup";
import { ActionForm } from "../../../forms";
import { PageHeader } from "../../../page-header";

export const metadata = { title: "Route map editor" };

/** Row 228: route map editor for the transport office. Stops are saved as a draft and published as a separate step. */
export default async function RouteMap({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [p, user] = await Promise.all([searchParams, account()]);
  const s = await scope(p.institution, p.role);
  if (s.role !== "transport") notFound();
  const [catalog, drafts] = await Promise.all([transportCatalog(s), routeDrafts(s)]);
  if (!catalog) notFound();
  const q = workspaceQuery(s);
  const route = catalog.routes.find(r => r.id === p.route) ?? null;
  const state = route ? drafts.get(route.id) : undefined;
  const waiting = state?.draft ?? null;
  // A bus-list route may wait for stop places; the draft editor needs every stop placed, so those go to the stop places page.
  const unplaced = route?.stops.filter(t => t.lat === null || t.lon === null).length ?? 0;
  const published = route?.stops.flatMap(t => t.lat !== null && t.lon !== null ? [{ id: t.id, label: t.label, lat: Number(t.lat), lon: Number(t.lon), offset: t.offset }] : []) ?? [];
  const start: EditorStart = waiting ? { stops: waiting.stops, after: state?.latest ?? 0, source: "draft" }
    : { stops: published, after: state?.latest ?? 0, source: published.length ? "published" : "empty" };
  // The first weekly departure turns "minutes from departure" back into clock times; without one the office types them.
  const base = route?.schedules.map(t => t.departure).sort()[0] ?? null;
  // An empty route opens over the college's other published stops, when there are any; otherwise over India.
  const home = fitView(catalog.routes.flatMap(r => r.stops.flatMap(t => t.lat !== null && t.lon !== null ? [{ lat: Number(t.lat), lon: Number(t.lon) }] : [])));
  const hidden = (name: string, value: string | number) => <input type="hidden" name={name} value={value} />;

  return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Route map editor" parent={{ href: `/transport/setup?${q}`, label: "Get buses running" }}
      context="Place each route’s stops in pickup order. Saving makes a draft; riders see the stops only after you publish them." />
    {!catalog.routes.length ? <section className="panel stack">
      <h2>No routes yet</h2>
      <p>Add a route, or import a sheet of routes, before placing stops.</p>
      <p className="row"><Link className="button" href={`/transport/setup?${q}#setup-routes`}>Add a route</Link>
        <Link className="button secondary" href={`/transport/setup/import?${q}`}>Import routes from a spreadsheet</Link></p>
    </section> : <nav className="panel stack" aria-labelledby="map-routes">
      <h2 id="map-routes">Choose a route</h2>
      <ul className="items">{catalog.routes.map(r => {
        const d = drafts.get(r.id)?.draft;
        return <li key={r.id}>
          <Link href={`/transport/setup/map?${q}&route=${r.id}#map-editor`} aria-current={r.id === route?.id ? "page" : undefined}>
            <strong>{r.code} · {r.label}</strong></Link>
          <p className="meta">{r.direction === "inbound" ? "To campus" : "From campus"} · {r.published_revision ? `${r.stops.length} stops published` : "No published stops"}{d ? " · Draft waiting" : ""}</p>
        </li>;
      })}</ul>
    </nav>}
    {route && waiting && <section className="panel stack" aria-labelledby="draft-waiting">
      <h2 id="draft-waiting">Draft waiting to be published</h2>
      <p>{waiting.stops.length} stops: {waiting.stops.map(t => t.label).join(" → ")}</p>
      {route.published_revision ? <p className="meta">Riders still see the {route.stops.length} published stops: {route.stops.map(t => t.label).join(" → ")}.</p>
        : <p className="meta">This route has no published stops yet, so riders can’t choose it.</p>}
      {route.schedules.length > 0 && <p className="meta">This route has weekly services. Retire them on the Transport page before publishing changed stops, then add them again.</p>}
      <ActionForm action={routeDraftAction} context={s} operation="publish-route-draft" label="Publish these stops"
        confirmation={`Riders will see these ${waiting.stops.length} stops for ${route.code} and can choose them for future trips.`} confirmationTitle="Publish route stops" confirmationLabel="Publish stops">
        {hidden("route", route.id)}{hidden("draft", waiting.revision)}
      </ActionForm>
      <ActionForm action={routeDraftAction} context={s} operation="discard-route-draft" label="Set this draft aside" secondary
        confirmation="The draft is kept in the route’s history but will no longer wait to be published. The published stops stay as they are." confirmationTitle="Set the draft aside" confirmationLabel="Set aside">
        {hidden("route", route.id)}{hidden("draft", waiting.revision)}
      </ActionForm>
    </section>}
    {route && unplaced > 0 && <section className="panel stack" aria-labelledby="unplaced-stops">
      <h2 id="unplaced-stops">{unplaced} {unplaced === 1 ? "stop has" : "stops have"} no place on the map yet</h2>
      <p>This route runs from the bus list. Place its stops one by one, and check places the driver’s phone or riders saved, on the stop places page. Its trips keep running meanwhile.</p>
      <p><Link className="button" href={`/transport/buses/places?${q}&route=${route.id}#stop-pins`}>Place and check stops</Link></p>
    </section>}
    {route && unplaced === 0 && <RouteMapEditor key={`${route.id}:${start.after}:${start.source}`} institution={s.institution}
      route={{ id: route.id, code: route.code, label: route.label, direction: route.direction }} start={start} base={base} tiles={transportTileTemplate()} home={home} />}
    {route && <p className="meta">Prefer typing? The coordinate list form for this route stays on the <Link href={`/transport?${q}#route-${route.id}`}>Transport page</Link> under Publish route stops.</p>}
    {!route && catalog.routes.length > 0 && <p className="empty-state">Choose a route above to place its stops.</p>}
  </Chrome>;
}
