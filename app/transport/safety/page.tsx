import { wallTime } from "../../../lib/time-format";
import {notFound} from "next/navigation";
import {account,scope,workspaceQuery} from "../../../lib/scope";
import {transportCrew,transportGuidance} from "../../../lib/transport/safety-office";
import {transportCatalog} from "../../../lib/transport/catalog";
import {transportSafetyAction} from "../../actions/transport-safety";
import {Chrome} from "../../chrome";
import {ActionForm} from "../../forms";
import {PageHeader} from "../../page-header";
import Link from "next/link";
import {verifiedEmergency} from "../../../lib/campus-extra";
import {FactSheet} from "../../experience/campus-extra-charts";
import {localeDateFormat} from "../../../lib/locale-format";

const channel={in_app:"Open Transport incidents in NEXUS",transport_desk:"Visit the campus transport desk"};
export const metadata = { title: "Transport safety" };

export default async function TransportSafety({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}){
  const [p,user]=await Promise.all([searchParams,account()]);
  const s=await scope(p.institution,p.role);
  if(!["student","driver","transport","principal"].includes(s.role))notFound();
  if(s.role==="student"&&!await transportCatalog(s))notFound();
  const [guidance,crew,verified]=await Promise.all([transportGuidance(s),transportCrew(s),verifiedEmergency(s)]);
  const approvedOn=localeDateFormat({dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Kolkata"});
  const current=guidance.find(x=>x.approved),pending=guidance.find(x=>!x.approved);
  const scheduled=crew.trips.filter(t=>t.state==="scheduled"),recent=crew.trips.filter(t=>t.state!=="scheduled");
  return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Transport safety" context="Approved instructions and the right place to ask for help."
      parent={{href:`/transport?${workspaceQuery(s)}`,label:"Transport"}}/>
    <section className="panel stack" aria-label="Emergency guidance">
      <h2>Emergency guidance</h2>
      <p className="meta">This page does not send an emergency alert or call for help.</p>
      {/* Row 227: only the principal-approved record; no phone number or contact is added here. */}
      {current&&verified&&verified.id===current.id&&<article className="panel stack">
        <h3>Verified emergency information</h3>
        <FactSheet facts={[["Approved by",`${verified.approved_by}, principal`],["Approved on",`${approvedOn.format(verified.approved_at)} IST`],
          ["Where to get help",channel[verified.channel]],["Checked by","Written by the transport office, then approved by the principal"]]}/>
        <p className="meta">The steps below are the approved text, word for word. NEXUS keeps no verified emergency phone number, so none is shown. Use the channel above; in immediate danger, seek emergency help directly when safe.</p>
      </article>}
      {current?<><p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{current.procedure}</p>
        {current.channel==="in_app" && s.role!=="principal"
          ?<Link className="button secondary" href={`/cases?kind=transport_incident&${workspaceQuery(s)}`}>{channel[current.channel]}</Link>
          :<p><strong>{channel[current.channel]}</strong></p>}</>:<p className="empty-state">No approved emergency instructions have been published here.</p>}
      {(s.role==="transport"||s.role==="principal")&&pending&&<article className="panel stack" aria-label="Guidance pending approval">
        <h3>Waiting for the principal</h3><p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{pending.procedure}</p><p>{channel[pending.channel]}</p>
        {s.role==="principal"&&<><ActionForm action={transportSafetyAction} context={s} operation="approve-guidance" label="Publish approved guidance"
          confirmation="Publish these instructions to this college’s riders and drivers?">
          <input type="hidden" name="guidance" value={pending.id}/>
        </ActionForm>
        <ActionForm action={transportSafetyAction} context={s} operation="decline-guidance" label="Decline this proposal" secondary>
          <input type="hidden" name="guidance" value={pending.id}/>
        </ActionForm></>}
      </article>}
      {s.role==="transport"&&!pending&&<ActionForm action={transportSafetyAction} context={s} operation="propose-guidance" label="Send guidance for approval">
        <label>Emergency procedure<textarea name="procedure" rows={5} maxLength={1600} required/></label>
        <label>Help channel<select name="channel"><option value="in_app">NEXUS incident report</option><option value="transport_desk">Campus transport desk</option></select></label>
      </ActionForm>}
    </section>
    {s.role==="transport"&&<section className="panel stack" aria-label="Dated trip crews">
      <h2>Dated trip crews</h2>
      <p className="meta">Assign an approved driver and, when needed, a different current transport team member as conductor. Changes stop once a trip has started.</p>
      {scheduled.length?<ul className="items">{scheduled.map(t=><li key={t.id}><article className="stack" aria-label={`${t.route} · ${t.day} ${wallTime(t.depart)}`}>
        <h3>{t.route} · {t.vehicle}</h3><p>{t.day} at {wallTime(t.depart)} IST</p>
        <ActionForm action={transportSafetyAction} context={s} operation="save-crew" label="Save trip crew">
          <input type="hidden" name="trip" value={t.id}/>
          <label>Trip driver<select name="driver" required defaultValue={t.driver??""}><option value="">Choose a driver</option>
            {crew.drivers.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <label>Trip conductor<select name="conductor" defaultValue={t.conductor??""}><option value="">No conductor</option>
            {crew.conductors.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        </ActionForm>
      </article></li>)}</ul>:<p className="empty-state">No dated trips are waiting to start.</p>}
      {recent.length>0&&<details><summary>Crews for started or closed trips</summary><ul className="items">
        {recent.map(t=><li key={t.id}><strong>{t.route} · {t.vehicle}</strong> · {t.day} at {wallTime(t.depart)} IST
          <p>{t.driver_name?"Driver: "+t.driver_name:"No driver recorded"} · {t.conductor_name?"Conductor: "+t.conductor_name:"No conductor recorded"}</p></li>)}
      </ul></details>}
    </section>}
  </Chrome>;
}
