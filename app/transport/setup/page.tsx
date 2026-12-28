import Link from "next/link";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { transportCatalog } from "../../../lib/transport/catalog";
import { routeDrafts, routeSetupStatus, setupSteps } from "../../../lib/transport/route-setup-store";
import { officeTripList } from "../../../lib/transport/trips";
import { transportAction } from "../../actions/transport";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import styles from "../../experience/route-setup.module.css";

const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const metadata = { title: "Get buses running" };

/** "Get buses running": the transport office's setup checklist, each step with its real count and the form that does it. */
export default async function TransportSetup({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [p, user] = await Promise.all([searchParams, account()]);
  const s = await scope(p.institution, p.role);
  if (s.role !== "transport") notFound();
  const [status, catalog, drafts, ops] = await Promise.all([routeSetupStatus(s), transportCatalog(s), routeDrafts(s), officeTripList(s)]);
  if (!status || !catalog) notFound();
  const q = workspaceQuery(s);
  const steps = setupSteps(status);
  const done = steps.filter(x => x.done).length;
  const published = catalog.routes.filter(r => r.published_revision);
  const vehicleOptions = catalog.vehicles.map(v => <option key={v.id} value={v.id}>{v.label}</option>);
  const driverOptions = ops.drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>);

  const action: Record<string, ReactNode> = {
    routes: <>
      <details><summary>Add one route</summary>
        <ActionForm action={transportAction} context={s} operation="create-route" label="Create route">
          <label>Route code<input name="code" required maxLength={30} /></label>
          <label>Route name<input name="title" required maxLength={120} /></label>
          <label>Direction<select name="direction"><option value="inbound">To campus</option><option value="outbound">From campus</option></select></label>
        </ActionForm>
      </details>
      <p><Link className="button secondary" href={`/transport/setup/import?${q}`}>Import routes from a spreadsheet</Link></p>
    </>,
    stops: catalog.routes.length ? <ul className="items">{catalog.routes.map(r => {
      const waiting = drafts.get(r.id)?.draft;
      return <li key={r.id}>
        <strong>{r.code} · {r.label}</strong> · {r.direction === "inbound" ? "To campus" : "From campus"}
        <p className="meta">{r.published_revision ? `${r.stops.length} stops published` : "No published stops"}{waiting ? ` · Draft with ${waiting.stops.length} stops waiting to be published` : ""}</p>
        <p><Link className="button secondary" href={`/transport/setup/map?${q}&route=${r.id}`}>{waiting ? "Review and publish the draft" : r.published_revision ? "Edit stops on the map" : "Place stops on the map"}</Link></p>
      </li>;
    })}</ul> : <p className="empty-state">Add a route first.</p>,
    vehicles: <>
      <details><summary>Add one bus</summary>
        <ActionForm action={transportAction} context={s} operation="create-vehicle" label="Create vehicle">
          <label>Vehicle label<input name="title" required maxLength={80} /></label>
          <label>Seats<input name="seats" type="number" min={1} max={250} required /></label>
          <label>Permitted capacity<input name="capacity" type="number" min={1} max={300} required /></label>
        </ActionForm>
      </details>
      {catalog.vehicles.length > 0 && <ul className="items">{catalog.vehicles.map(v => <li key={v.id}>{v.label} · {v.seat_capacity===null?"seats not added yet":`${v.seat_capacity} seats · ${v.permitted_capacity} riders permitted`}</li>)}</ul>}
    </>,
    schedules: published.length && catalog.vehicles.length ? <details><summary>Add a weekly service</summary>
      <ActionForm action={transportAction} context={s} operation="create-schedule" label="Save weekly service">
        <label>Published route<select name="route" required defaultValue=""><option value="" disabled>Choose a route</option>
          {published.map(r => <option key={r.id} value={r.id}>{r.code} · {r.label}</option>)}</select></label>
        <label>Vehicle<select name="vehicle" required defaultValue=""><option value="" disabled>Choose a vehicle</option>{vehicleOptions}</select></label>
        <label>Service day<select name="weekday">{days.map((x, i) => <option key={x} value={i + 1}>{x}</option>)}</select></label>
        <label>Departure (IST)<input name="departure" type="time" required /></label>
        <p className="meta">The departure is the first stop’s pickup time. Add one service for each day the bus runs.</p>
      </ActionForm>
    </details> : published.length ? <p className="meta">Add a bus first.</p> : null,
    drivers: ops.drivers.length && catalog.vehicles.length ? <details><summary>Set up a NEXUS Driver phone</summary>
      <p><Link href="/driver/get-app">Driver app download and guide</Link> · Kannada and English steps to put the NEXUS Driver app on the bus phone.</p>
      <ActionForm action={transportAction} context={s} operation="bind-driver-phone" label="Issue driver phone enrollment code">
        <label>Bus<select name="vehicle" required defaultValue=""><option value="" disabled>Select bus</option>{vehicleOptions}</select></label>
        <label>Driver<select name="driver" required defaultValue=""><option value="" disabled>Select driver</option>{driverOptions}</select></label>
        <label>Driver PIN (4 digits)<input name="primaryPin" type="password" pattern="[0-9]{4}" inputMode="numeric" required autoComplete="new-password" /></label>
        <label>Backup driver<select name="backup" defaultValue=""><option value="">No backup</option>{driverOptions}</select></label>
        <label>Distinct backup PIN (4 digits, when used)<input name="backupPin" type="password" pattern="[0-9]{4}" inputMode="numeric" autoComplete="new-password" /></label>
      </ActionForm>
    </details> : <p className="meta">{ops.drivers.length ? "Add a bus first." : "Drivers need no email: the bus phone unlocks with their PIN."}</p>,
    trips: status.live && status.expectedTrips > 0 ? <ActionForm action={transportAction} context={s} operation="create-week-trips" label="Create trips for the next 7 days">
      <p className="meta">Adds the missing trips of your weekly services now, each with the bus’s main driver. Holidays in the college calendar are left out. Trips that exist stay as they are.</p>
    </ActionForm> : null,
    boarding: catalog.vehicles.length ? <>
      <details><summary>Issue a boarding screen credential</summary>
        <ActionForm action={transportAction} context={s} operation="issue-boarding-device" label="Issue boarding screen credential">
          <label>Boarding vehicle<select name="vehicle" required defaultValue=""><option value="" disabled>Choose a vehicle</option>{vehicleOptions}</select></label>
          <label>Device name<input name="label" maxLength={100} required /></label>
        </ActionForm>
      </details>
      <p><Link href="/transport/sticker" className="button secondary">Print a sticker</Link></p>
    </> : null,
  };

  return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Get buses running" parent={{ href: `/transport?${q}`, label: "Transport office" }}
      context="Seven steps from no routes to students boarding. Each count is read from your college’s own records." />
    <section className={`panel stack ${styles.summary}`} aria-labelledby="setup-progress">
      <h2 id="setup-progress">{done} of {steps.length} steps done</h2>
      <div className={styles.bar} aria-hidden="true">{steps.map(x => <span key={x.key} data-done={x.done} />)}</div>
      <p className="meta">{done === steps.length ? "Every step has records. Keep the timetable up to date." :
        `Next: ${steps.find(x => !x.done)!.title.toLowerCase()}.`}</p>
    </section>
    <ol className={styles.checklist} aria-label="Setup steps">
      {steps.map((x, i) => <li key={x.key} id={`setup-${x.key}`} className={styles.step} data-done={x.done}>
        <span className={styles.mark} aria-hidden="true">{x.done ? "✓" : i + 1}</span>
        <div className={styles.stepBody}>
          <h3>{x.title}</h3>
          <p><span className={styles.count}>{x.done ? "Done" : "Not done"}</span> · {x.count}</p>
          <p className="meta">{x.next}</p>
          {action[x.key]}
        </div>
      </li>)}
    </ol>
    <p className="nx-page-links"><Link className="button secondary" href={`/transport?${q}`}>Back to the transport office</Link></p>
  </Chrome>;
}
