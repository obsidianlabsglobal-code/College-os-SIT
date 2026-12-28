"use client";
import { wallTime } from "../../lib/time-format";
import { useActionState, useRef, useState } from "react";
import { importFleetAction, type FleetImportState } from "../actions/transport";
import { orLost } from "../../lib/lost-answer";

const header = "bus,seats,capacity,route_code,route_name,direction,service_date,driver_email,stop_name,latitude,longitude,scheduled_time";

export function FleetImport({institution}:{institution:string}) {
  const [state, run, busy] = useActionState(orLost(importFleetAction, false), {} as FleetImportState);
  const [csv, setCsv] = useState("");
  const [reviewed, setReviewed] = useState("");
  const [fileError, setFileError] = useState("");
  const selection = useRef(0);
  const editable = csv !== reviewed;
  return <section className="panel stack" aria-labelledby="fleet-import-title">
    <h2 id="fleet-import-title">Import a fleet from CSV</h2>
    <p>Set up to seven new buses at once. This publishes ordered stops and schedules a first trip with its assigned driver. It does not start tracking, activate a trip or replace existing records.</p>
    <details><summary>Required columns</summary>
      <p className="meta">One row per stop, earliest first for each route. Use a single service date, local 24-hour times in IST, and the email of a current driver. Do not include student information or phone credentials.</p>
      <p style={{overflowWrap:"anywhere"}}>{header}</p>
    </details>
    <label>Choose CSV file<input type="file" accept=".csv,text/csv" disabled={busy} onChange={e=>{
      const file=e.target.files?.[0], chosen=++selection.current;
      setFileError("");
      if(!file)return;
      if(file.size>64_000){setFileError("Choose a CSV file no larger than 64 KB.");return;}
      void file.text().then(value=>{if(selection.current===chosen)setCsv(value);},()=>{if(selection.current===chosen)setFileError("Could not read this file.");});
    }}/></label>
    {fileError&&<p role="alert">{fileError}</p>}
    <form action={run} className="stack" onSubmit={e=>{
      const submitted=(e.nativeEvent as SubmitEvent).submitter;
      if(submitted?.getAttribute("value")==="preview")setReviewed(csv);
    }}>
      <input type="hidden" name="institution" value={institution}/>
      <input type="hidden" name="token" value={editable?"":state.preview?.token??""}/>
      <label>Fleet CSV<textarea name="csv" rows={5} required maxLength={64_000} value={csv} disabled={busy}
        onChange={e=>{selection.current++;setCsv(e.target.value);}} /></label>
      <div className="row">
        <button className="button" name="intent" value="preview" disabled={busy}>Preview import</button>
        {state.preview&&!editable&&<button className="button" name="intent" value="confirm" disabled={busy}>Confirm fleet import</button>}
      </div>
      {state.preview&&!editable&&<section aria-label="Fleet import preview" className="stack">
        <h3>Dry run: {state.preview.buses} {state.preview.buses===1?"bus":"buses"} · {state.preview.date}</h3>
        <p>No records written. Trips will be {state.preview.mode === "live" ? "scheduled for live operation" : "scheduled in simulated mode"}. Confirm within 15 minutes.</p>
        <ul className="items">{state.preview.lines.map(line=><li key={line.route+" "+line.direction}>
          <strong>{line.route}</strong> · {line.bus} · {line.direction==="inbound"?"To campus":"From campus"} · {line.driver}
          <ul>{line.stops.map(stop=><li key={stop.name}>{wallTime(stop.time)} IST · {stop.name} ({stop.lat}, {stop.lon})</li>)}</ul>
        </li>)}</ul>
      </section>}
      {state.error&&<p role="alert">{state.error}</p>}
      {state.message&&<p role="status">{state.message}</p>}
    </form>
  </section>;
}
