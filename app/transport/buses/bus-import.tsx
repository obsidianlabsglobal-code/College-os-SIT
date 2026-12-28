"use client";
import { useActionState, useRef, useState } from "react";
import { importBusListAction, type BusImportState } from "../../actions/bus-list";
import { twelveHour } from "../../../lib/transport/bus-list-sheet";
import styles from "./bus-list.module.css";
import { orLost } from "../../../lib/lost-answer";

const header = "route, area, driver, driver_phone, incharge, incharge_phone, no, name, pickup, year, time";

/** The college's bus list from a sheet: preview every bus with its stops, riders and rows to check, then save. */
export function BusImport({ institution, role }: { institution: string; role: string }) {
  const [state, run, busy] = useActionState(orLost(importBusListAction, false), {} as BusImportState);
  const [sheet, setSheet] = useState("");
  const [reviewed, setReviewed] = useState("");
  const [fileError, setFileError] = useState("");
  const selection = useRef(0);
  const preview = sheet === reviewed ? state.preview : undefined;
  const riders = preview?.buses.reduce((n, b) => n + b.riders, 0) ?? 0;
  const links = preview?.buses.reduce((n, b) => n + b.links, 0) ?? 0;
  return <section className="panel stack" aria-labelledby="bus-import-title">
    <h2 id="bus-import-title">Import the bus list</h2>
    <p>Add every bus with its driver, route in-charge, pickup points and riders from the college’s sheet. Importing a bus again replaces its pickup points and the riders listed on the sheet; riders who chose a bus in the app stay.</p>
    <details><summary className={styles.summary}>Columns the sheet needs</summary>
      <p className="meta">One row per rider. The first row names the columns. Route, name and pickup point are needed; area, driver, driver phone, in-charge, in-charge phone, number, year and time are used when present. Times can be written 7.45 AM or 7:45 AM. Year “Faculty” marks a teacher.</p>
      <p className={styles.code}><code>{header}</code></p>
      <p className="meta">From Excel or Google Sheets, select the cells with the column names and paste them below, or save as CSV and choose the file.</p>
    </details>
    <label>Choose a CSV or TSV file<input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" disabled={busy} onChange={e => {
      const file = e.target.files?.[0], chosen = ++selection.current;
      setFileError("");
      if (!file) return;
      if (file.size > 120_000) { setFileError("Choose a file no larger than 120 KB."); return; }
      if (/\.xlsx?$/i.test(file.name)) { setFileError("Excel files can’t be read here. In Excel choose Save As, CSV, or copy the cells and paste them below."); return; }
      void file.text().then(value => { if (selection.current === chosen) setSheet(value); }, () => { if (selection.current === chosen) setFileError("Could not read this file."); });
    }} /></label>
    {fileError && <p role="alert">{fileError}</p>}
    <form action={run} className="stack" onSubmit={e => {
      if ((e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "preview") setReviewed(sheet);
    }}>
      <input type="hidden" name="institution" value={institution} />
      <input type="hidden" name="role" value={role} />
      <input type="hidden" name="token" value={preview?.token ?? ""} />
      <label>Bus list sheet<textarea name="sheet" rows={6} required maxLength={120_000} value={sheet} disabled={busy}
        onChange={e => { selection.current++; setSheet(e.target.value); }} /></label>
      <div className="row">
        <button className="button" name="intent" value="preview" disabled={busy}>Preview bus list</button>
        {preview?.token && <button className="button" name="intent" value="confirm" disabled={busy}>Save bus list</button>}
      </div>
      {preview && <section aria-label="Bus list preview" className="stack">
        <h3>{preview.problems.length ? "The sheet can’t be read yet" : `Ready: ${preview.buses.length} ${preview.buses.length === 1 ? "bus" : "buses"}, ${riders} riders`}</h3>
        {preview.problems.map(x => <p key={x} role="alert">{x}</p>)}
        {!preview.problems.length && <p>Nothing is saved yet. Save within 15 minutes. {links} {links === 1 ? "student matches" : "students match"} one account by name and will be linked; the rest join when they choose their bus.</p>}
        {preview.buses.length > 0 && <ul className="items">{preview.buses.map(b => <li key={b.code}>
          <strong>{b.code} · {b.area}</strong> · {b.stops} stops · {b.riders} riders{b.faculty ? ` (${b.faculty} faculty)` : ""}{b.first ? ` · first pickup ${twelveHour(Number(b.first.slice(0, 2)) * 60 + Number(b.first.slice(3)))}` : ""}
          <p className="meta">{b.existing ? "Bus already listed: its pickup points and sheet riders are replaced." : "New bus."}{b.driver ? "" : " No driver name."}</p>
        </li>)}</ul>}
        {preview.odd.length > 0 && <><h3>Rows to check ({preview.odd.length})</h3>
          <ul className="items">{preview.odd.map((o, i) => <li key={i}>{o.text}</li>)}</ul></>}
      </section>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.message && <p role="status">{state.message}</p>}
    </form>
  </section>;
}
