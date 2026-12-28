"use client";
import { wallTime } from "../../../lib/time-format";
import { useActionState, useRef, useState } from "react";
import { importRoutesAction, type RouteImportState } from "../../actions/route-setup";
import styles from "../../experience/route-setup.module.css";
import { orLost } from "../../../lib/lost-answer";

const header = "route_code,route_name,stop_order,stop_name,latitude,longitude,pickup_time,direction";

/** Routes from a spreadsheet: preview every row with its problems, then save each route's stops as a draft. Mirrors the fleet import. */
export function RouteImport({ institution }: { institution: string }) {
  const [state, run, busy] = useActionState(orLost(importRoutesAction, false), {} as RouteImportState);
  const [sheet, setSheet] = useState("");
  const [reviewed, setReviewed] = useState("");
  const [fileError, setFileError] = useState("");
  const selection = useRef(0);
  const editable = sheet !== reviewed;
  const preview = !editable ? state.preview : undefined;
  const bad = preview ? preview.problems.length + preview.rows.filter(r => r.errors.length).length : 0;
  return <section className="panel stack" aria-labelledby="route-import-title">
    <h2 id="route-import-title">Import routes from a spreadsheet</h2>
    <p>Add many routes and their stops at once. Each route is saved as a draft: nothing is published, and no student sees it, until you check it on the map and publish it.</p>
    <details><summary>Columns the sheet needs</summary>
      <p className="meta">One row per stop. The first row names the columns: route code, route name, stop order, stop name, latitude, longitude, pickup time. Add a direction column (To campus or From campus) if some routes run home; without it every route is To campus. Times are 24-hour or with AM/PM, in IST. Copy each position from a maps app.</p>
      <p style={{ overflowWrap: "anywhere" }}>{header}</p>
      <p className="meta">From Excel or Google Sheets, either save as CSV and choose the file, or select the cells (with the column names) and paste them into the box below.</p>
    </details>
    <label>Choose CSV file<input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" disabled={busy} onChange={e => {
      const file = e.target.files?.[0], chosen = ++selection.current;
      setFileError("");
      if (!file) return;
      if (file.size > 64_000) { setFileError("Choose a file no larger than 64 KB."); return; }
      if (/\.xlsx?$/i.test(file.name)) { setFileError("Excel files can’t be read here. In Excel choose Save As, CSV, or copy the cells and paste them below."); return; }
      void file.text().then(value => { if (selection.current === chosen) setSheet(value); }, () => { if (selection.current === chosen) setFileError("Could not read this file."); });
    }} /></label>
    {fileError && <p role="alert">{fileError}</p>}
    <form action={run} className="stack" onSubmit={e => {
      const submitted = (e.nativeEvent as SubmitEvent).submitter;
      if (submitted?.getAttribute("value") === "preview") setReviewed(sheet);
    }}>
      <input type="hidden" name="institution" value={institution} />
      <input type="hidden" name="token" value={preview?.token ?? ""} />
      <label>Route sheet<textarea name="sheet" rows={6} required maxLength={64_000} value={sheet} disabled={busy}
        onChange={e => { selection.current++; setSheet(e.target.value); }} /></label>
      <div className="row">
        <button className="button" name="intent" value="preview" disabled={busy}>Preview routes</button>
        {preview?.token && <button className="button" name="intent" value="confirm" disabled={busy}>Save routes as drafts</button>}
      </div>
      {preview && <section aria-label="Route import preview" className="stack">
        <h3>{bad ? `${bad} ${bad === 1 ? "problem" : "problems"} to fix before saving` :
          `Ready: ${preview.plan.length} ${preview.plan.length === 1 ? "route" : "routes"}, ${preview.rows.length} stops`}</h3>
        <p>No records written yet.{preview.token ? " Save within 15 minutes." : " Fix the marked rows in your sheet, then preview again."}</p>
        {preview.problems.map(x => <p key={x} role="alert">{x}</p>)}
        {preview.plan.length > 0 && <ul className="items">{preview.plan.map(r => <li key={r.code + r.direction}>
          <strong>{r.code} · {r.name}</strong> · {r.direction === "inbound" ? "To campus" : "From campus"} · {r.stops} stops · first pickup {wallTime(r.first)} IST
          <p className="meta">{r.existing ? `Route already exists: its published stops stay live until you publish this draft${r.replaces ? ", and this replaces its waiting draft" : ""}.` : "New route."}</p>
        </li>)}</ul>}
        {preview.rows.length > 0 && <div className={styles.tableWrap}><table className={styles.table}>
          <caption className="meta">Every row of the sheet, with what needs fixing</caption>
          <thead><tr><th scope="col">Row</th><th scope="col">Route</th><th scope="col">Order</th><th scope="col">Stop</th><th scope="col">Position</th><th scope="col">Pickup</th><th scope="col">Check</th></tr></thead>
          <tbody>{preview.rows.map(r => <tr key={r.row} data-error={r.errors.length > 0}>
            <td>{r.row}</td><td>{r.code}{r.name ? ` · ${r.name}` : ""}</td><td>{r.order}</td><td>{r.stop}</td><td>{r.lat}, {r.lon}</td><td>{r.time}</td>
            <td>{r.errors.length ? r.errors.map(x => <p key={x} className={styles.rowError}>{x}</p>) : "OK"}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.message && <p role="status">{state.message}</p>}
    </form>
  </section>;
}
