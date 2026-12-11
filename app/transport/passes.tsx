import {workspaceQuery,type Scope} from "../../lib/scope";
import Link from "next/link";
import {officeTransportPasses,riderTransportPass} from "../../lib/transport/passes";
import {transportAction} from "../actions/transport";
import {ActionForm} from "../forms";
import {WalletPass} from "../experience/campus-ops-charts";
const day=new Intl.DateTimeFormat("en-GB",{dateStyle:"long",timeZone:"Asia/Kolkata"});
const status={
  valid:"Valid",expired:"Expired",pending:"Not yet valid",revoked:"Revoked",route_changed:"Not valid for your current route",
} as const;

const todayIst=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(new Date());

export async function RiderPass({scope}:{scope:Scope}){
  const p=await riderTransportPass(scope);
  // Row 217: no pass yet. Say what to do instead of showing nothing; the request goes through the existing requests form.
  if(!p)return scope.role!=="student"?null:<section className="panel stack" aria-label="Bus pass">
    <h2>Bus pass</h2>
    <p className="empty-state">You don’t have a bus pass in NEXUS yet. The transport office issues it for the route you chose here.</p>
    <p className="meta">Ask at the transport office, or send a request: choose Transport as the kind of request and name your route and stop.</p>
    <p><Link className="button secondary" href={`/requests?${workspaceQuery(scope)}`}>Request a bus pass</Link></p>
  </section>;
  return <section className="panel stack" aria-label="Your transport pass">
    <h2>Your transport pass</h2>
    <WalletPass tone={p.status==="valid"?"valid":p.status==="pending"?"waiting":"ended"} starts={p.starts} ends={p.ends} today={todayIst()}>
      <p><strong>{status[p.status]}</strong> · {p.route}</p>
      <p><time dateTime={p.starts}>{day.format(new Date(p.starts))}</time> through <time dateTime={p.ends}>{day.format(new Date(p.ends))}</time> (IST).</p>
    </WalletPass>
    <p className="meta">This is your office-issued route entitlement. It is not a boarding code or a payment receipt.</p>
    <p className="meta">To board, scan the QR code shown on your bus. The pass itself carries no code to scan.</p>
  </section>;
}

export async function OfficePasses({scope}:{scope:Scope}){
  const {eligible,passes}=await officeTransportPasses(scope);
  return <section className="panel stack" aria-label="Transport passes">
    <h2>Transport passes</h2>
    <p className="meta">Issue a dated entitlement for a current rider’s selected route. It does not send a payment request or change QR boarding rules.</p>
    {eligible.length?<details><summary>Issue a pass</summary>
      <ActionForm action={transportAction} context={scope} operation="issue-pass" label="Issue transport pass">
        <label>Rider<select name="student" required defaultValue=""><option value="" disabled>Choose a rider</option>
          {eligible.map(r=><option key={r.id} value={r.id}>{r.name} · {r.route}</option>)}
        </select></label>
        <label>Valid from<input type="date" name="from" required/></label>
        <label>Valid through<input type="date" name="to" required/></label>
      </ActionForm>
    </details>:<p className="empty-state">No eligible riders have selected a route.</p>}
    {passes.length>0&&<ul className="items">{passes.map(p=><li key={p.id}>
      <strong>{eligible.find(r=>r.id===p.student)?.name??"Former rider"} · {p.route}</strong>
      <p>{status[p.status]} · {day.format(new Date(p.starts))} to {day.format(new Date(p.ends))}</p>
      {p.status!=="revoked"&&<ActionForm action={transportAction} context={scope} operation="revoke-pass" label="Revoke pass" secondary
        confirmation="This pass becomes invalid immediately. Any new pass must be issued separately.">
        <input type="hidden" name="pass" value={p.id}/>
      </ActionForm>}
    </li>)}</ul>}
  </section>;
}
