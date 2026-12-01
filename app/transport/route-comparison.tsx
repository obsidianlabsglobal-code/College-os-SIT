"use client";

import {useState,type FormEvent} from "react";
import {compareRoutePlans,type RouteScenario} from "../../lib/transport/route-comparison";

// The page passes the viewer's date and number format (ID-011), so the server and browser render the same text.
export function RouteComparison({locale="en-IN"}:{locale?:string}){
  const cost=new Intl.NumberFormat(locale,{style:"currency",currency:"INR",maximumFractionDigits:2});
  const [result,setResult]=useState<ReturnType<typeof compareRoutePlans>>();
  function calculate(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const values=new FormData(event.currentTarget);
    const read=(key:string)=>Number(values.get(key));
    const plan=(key:string):RouteScenario=>({distanceKm:read(key+"km"),costPerKm:read(key+"cost"),otherCost:read(key+"other"),seats:read(key+"seats"),permitted:read(key+"limit")});
    setResult(compareRoutePlans(read("riders"),read("trips"),plan("current"),plan("alternative")));
  }
  return <details><summary>Compare two route plans</summary>
    <form className="stack" onSubmit={calculate} aria-label="Compare route plans">
      <p className="meta">Only estimated running costs are compared. Enter aggregate peak demand, not rider identities. Nothing here changes service.</p>
      <label>Peak riders per trip<input type="number" name="riders" min={0} max={600} required/></label>
      <label>Number of trips to compare<input type="number" name="trips" min={1} max={365} defaultValue={1} required/></label>
      {(["current","alternative"] as const).map(id=><fieldset className="stack" key={id}>
        <legend>{id==="current"?"Current route":"Alternative route"}</legend>
        <label>Distance per trip (km)<input type="number" name={id+"km"} min={0.1} max={100_000} step="any" required/></label>
        <label>Running cost per km (₹)<input type="number" name={id+"cost"} min={0} max={100_000} step="any" required/></label>
        <label>Other cost per trip (₹)<input type="number" name={id+"other"} min={0} max={100_000} step="any" defaultValue={0} required/></label>
        <label>Seats<input type="number" name={id+"seats"} min={1} max={250} required/></label>
        <label>Permitted riders<input type="number" name={id+"limit"} min={1} max={300} required/></label>
      </fieldset>)}
      <button className="button secondary" type="submit">Compare plans</button>
      <div role="status">
        {result===null&&<p>Check the distance, cost and capacity assumptions. Permitted capacity cannot be below the seat count.</p>}
        {result&&<>
          <p>Estimated cost: {cost.format(result.current.cost/100)} currently; {cost.format(result.alternative.cost/100)} for the alternative.</p>
          <p>{result.alternative.withinCapacity?"The alternative stays within the entered permitted capacity.":"The alternative exceeds the entered permitted capacity. Do not use it as proposed."}</p>
          <p>{result.alternative.seatShortfall} riders would not have seats at the entered peak.</p>
          <p>Verify route safety, actual demand and vehicle restrictions with the transport office before changing service.</p>
        </>}
      </div>
    </form>
  </details>;
}
