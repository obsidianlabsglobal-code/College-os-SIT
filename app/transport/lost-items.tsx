import type {Scope} from "../../lib/scope";
import {itemCategories,transportLostItems} from "../../lib/transport/lost-items";
import {ActionForm} from "../forms";
import {transportAction} from "../actions/transport";
import {StepFlow} from "../experience/step-flow";
const labels={bag:"Bag",electronics:"Electronics",clothing:"Clothing",documents:"Documents",other:"Other"};
export async function LostItems({scope}:{scope:Scope}){
  const {trips,items}=await transportLostItems(scope);
  const office=scope.role==="transport";
  // Row 226: riders always see where to report; the office card stays hidden until there is something to handle.
  if(!trips.length&&!items.length)return office?null:<section className="panel stack" aria-label="Bus lost and found">
    <h2>Bus lost and found</h2>
    <p className="empty-state">Nothing reported. If you leave something on a bus, report it here for any trip you were on in the last 30 days.</p>
    <p className="meta">The report form appears after your first trip. The transport office reviews reports privately.</p>
  </section>;
  return <section className="panel stack" aria-label="Bus lost and found">
    <h2>Bus lost and found</h2>
    <p className="meta">{office?"Compare reports privately. Mark an item returned only after verifying ownership and handing it over.":"The transport office reviews your report privately. Do not include passwords, card numbers, or identity document numbers."}</p>
    {!!trips.length&&<details><summary>{office?"Record a found item":"Report a lost item"}</summary>
      <ActionForm action={transportAction} context={scope} operation={office?"record-found-item":"report-lost-item"} once label={office?"Save found item":"Send private lost-item report"}>
        <label>Trip<select name="trip" required defaultValue=""><option value="" disabled>Choose trip</option>
          {trips.map(t=><option value={t.id} key={t.id}>{t.label} · {t.day}</option>)}
        </select></label>
        <label>Item type<select name="category" required>{itemCategories.map(c=><option key={c} value={c}>{labels[c]}</option>)}</select></label>
        <label>Identifying details<textarea name="details" minLength={3} maxLength={300} required/></label>
      </ActionForm>
    </details>}
    {items.filter(i=>i.kind==="lost").map(i=>{
      const matches=office?items.filter(x=>x.kind==="found"&&!x.closed&&x.category===i.category&&x.trip===i.trip):[];
      const trip=trips.find(t=>t.id===i.trip);
      return <article key={i.id} className="stack">
        <h3>{labels[i.category]} · {i.closed?"Returned":"Awaiting review"}</h3>
        <StepFlow steps={["Reported","Reviewing","Returned"]} current={i.closed?2:1} outcome={i.closed?"resolved":undefined}/>
        <p>{i.details}</p>
        {trip&&<p className="meta">{trip.label} · {trip.day}</p>}
        {!i.closed&&matches.length>0&&<ActionForm action={transportAction} context={scope} operation="resolve-lost-item" label="Record verified return"
          confirmation="Confirm you verified the item's owner and handed it over. This closes both reports.">
          <input type="hidden" name="lost" value={i.id}/>
          <label>Possible matching item<select name="found" required defaultValue=""><option value="" disabled>Choose a verified match</option>
            {matches.map(x=><option key={x.id} value={x.id}>{x.details}</option>)}
          </select></label>
        </ActionForm>}
      </article>;
    })}
    {office&&items.some(i=>i.kind==="found")&&<details><summary>Found inventory</summary>
      <ul className="items">{items.filter(i=>i.kind==="found").map(i=><li key={i.id}>{labels[i.category]} · {i.details} · {i.closed?"Returned":"Held by transport office"}</li>)}</ul>
    </details>}
  </section>;
}
