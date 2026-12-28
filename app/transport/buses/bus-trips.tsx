"use client";
import { useActionState, useState } from "react";
import { busTripsAction, type BusTripsState } from "../../actions/bus-list";
import { minutesClock } from "../../../lib/time-format";
import styles from "./bus-list.module.css";
import { orLost } from "../../../lib/lost-answer";

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const driverWords = { new: "a new driver is added", existing: "driver already in NEXUS", none: "no driver", unclear: "driver unclear" } as const;

/** "Get these buses ready for trips": seats for new vehicles and service days, a preview of every bus, then confirm. */
export function BusTrips({ institution, role, waiting }: { institution: string; role: string; waiting: number }) {
  const [state, run, busy] = useActionState(orLost(busTripsAction, false), {} as BusTripsState);
  const [form, setForm] = useState("");
  const [reviewed, setReviewed] = useState("");
  const preview = form === reviewed ? state.preview : undefined;
  const ready = preview?.plan.filter(p => p.ready).length ?? 0;
  return <section className="panel stack" aria-labelledby="bus-trips-title">
    <h2 id="bus-trips-title">Get these buses ready for trips</h2>
    <p>{waiting} {waiting === 1 ? "bus doesn’t" : "buses don’t"} run as a route yet. This adds each one’s driver, vehicle, route with its stops in order and weekly services, so trips can run. Stops get their place on the map later, from the driver’s phone, riders at their stop or you.</p>
    <form action={run} className="stack" onChange={e => setForm(new FormData(e.currentTarget).getAll("days").join(",") + "|" + new FormData(e.currentTarget).get("seats"))}
      onSubmit={e => { if ((e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "preview") setReviewed(form); }}>
      <input type="hidden" name="institution" value={institution} />
      <input type="hidden" name="role" value={role} />
      <input type="hidden" name="token" value={preview?.token ?? ""} />
      <label>Seats in each bus (leave empty if not known yet)<input name="seats" type="number" min={1} max={250} inputMode="numeric" disabled={busy} /></label>
      <p className="meta">Used for buses that get a new vehicle record. A vehicle already in NEXUS keeps its own seats. Empty is fine: add each bus’s seats later under its number plate.</p>
      <fieldset className={styles.days}><legend>Days the buses run</legend>
        {days.map((d, i) => <label key={d} className={styles.day}><input type="checkbox" name="days" value={i + 1} defaultChecked={i < 6} disabled={busy} />{d}</label>)}
      </fieldset>
      <div className="row">
        <button className="button" name="intent" value="preview" disabled={busy}>Preview</button>
        {preview?.token && <button className="button" name="intent" value="confirm" disabled={busy}>Get {ready} {ready === 1 ? "bus" : "buses"} ready</button>}
      </div>
      {preview && <section aria-label="What will be added" className="stack">
        <h3>{ready ? `${ready} of ${preview.plan.length} ${preview.plan.length === 1 ? "bus" : "buses"} can be made ready` : "No bus can be made ready yet"}</h3>
        <p>Nothing is saved yet. Confirm within 15 minutes. Runs {preview.days.map(d => days[d - 1]).join(", ")}; new vehicles get {preview.seats === null ? "no seat count yet" : `${preview.seats} seats`}.</p>
        <ul className="items">{preview.plan.map(p => <li key={p.code}>
          <strong>{p.code} · {p.area}</strong> · {p.stops} stops{p.departure !== null ? ` · leaves ${minutesClock(p.departure)}` : ""}
          <p className="meta">{p.ready ? `Vehicle ${p.vehicle}${p.newVehicle ? " (new)" : " (already in NEXUS)"} · ${p.driverName ? `${p.driverName}: ` : ""}${driverWords[p.driver]}` : "Not ready."}</p>
          {[...p.problems, ...p.notes].map(x => <p key={x} className="meta">{x}</p>)}
        </li>)}</ul>
      </section>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.message && <p role="status">{state.message}</p>}
    </form>
  </section>;
}
