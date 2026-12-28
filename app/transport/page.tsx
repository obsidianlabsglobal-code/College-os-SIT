import { Framed, PageFrame } from "../skeleton";
import { wallTime } from "../../lib/time-format";
import {RouteGeometry} from "./route-geometry";
import {SetupProgress} from "./setup/progress";
import {routeDrafts,routeSetupStatus} from "../../lib/transport/route-setup-store";
import {transportStoredGeometry} from "../../lib/transport/route-geometry";
import {LostItems} from "./lost-items";
import { RiderMyBus, RiderRoute, RiderSafety } from "../experience/rider";
import {CommandCentre} from "./command-centre";
import {OfficeOccupancy} from "./occupancy";
import {OfficePasses,RiderPass} from "./passes";
import {RiderSchedule} from "./rider-schedule";
import {StopEvents} from "./stop-events";
import { FleetImport } from "./fleet-import";
import { FleetTable } from "./fleet-table";
import { officeRepairTimeline } from "../../lib/transport/campus-ops";
import { maintenanceDesk } from "../../lib/transport/maintenance";
import { officeAccidentResponses,riderReplacements } from "../../lib/transport/incident-responses";
import { SosDesk,TransportOversight } from "./oversight";
import { busSosDesk,availableRouteTeachers,routeTeacherAssignments } from "../../lib/transport/sos";
import { transportOversight } from "../../lib/transport/oversight";
import { backupView } from "../../lib/transport/rider-backup";
import { officeBoardingDevices,officeBoardingLog,riderBoardingHistory } from "../../lib/transport/boarding";
import { BoardingOffice,RiderBoarding } from "./boarding-workspace";
import { officeEtaFeedback } from "../../lib/transport/feedback";
import { DisruptionOffice, DisruptionRider } from "./notices";
import { officeDisruptions, riderDisruptions } from "../../lib/transport/disruptions";
import { riderTransportPreferences } from "../../lib/transport/pickup-alerts";
import { BusTimeline } from "./timeline";
import { studentTimeline } from "../../lib/transport/student-timeline";
import { officeTripList, studentActiveTrip } from "../../lib/transport/trips";
import { transportDevices } from "../../lib/transport/telemetry";
import { OfficeOperations } from "./operations";
import { WeekTrips } from "./week-trips";
import { noBusDays, noBusToday, tripDays, weekPlan, type NoBusDay } from "../../lib/transport/week-trips";
import Link from "next/link";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery , type Scope } from "../../lib/scope";
import { transportCatalog, type TransportRoute } from "../../lib/transport/catalog";
import { transportAction } from "../actions/transport";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { PageHeader } from "../page-header";
import { Part } from "../part";
import { busChoices, myBus, myStopRemoved } from "../../lib/transport/bus-list";
import { YourBus } from "./your-bus";
import { cookies } from "next/headers";
import { pushPublicKey } from "../../lib/push";
/** Stops or Map: the link's choice, else the one remembered from last time, else Stops. */
async function busView(param?:string):Promise<"stops"|"map">{
  if(param==="map"||param==="stops")return param;
  return (await cookies()).get("nexus_bus_view")?.value==="map"?"map":"stops";
}

const day=["","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
const routeName=(r:TransportRoute)=>r.label;
const collegeDay=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(new Date());
/** A holiday on which no bus runs, said first: "No buses today: Christmas". */
function NoBusesToday({days}:{days:readonly NoBusDay[]}){
  const title=noBusToday(days,collegeDay());
  return title?<p className="panel" role="status"><strong>No buses today: {title}</strong></p>:null;
}
const h=(name:string,value:string|number)=><input type="hidden" name={name} value={value} />;

export const metadata = { title: "Transport" };

export default async function Transport({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}){
  const [p,user]=await Promise.all([searchParams,account()]);
  const s=await scope(p.institution,p.role);
  if(s.role==="driver") return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Driver transport tools" parent={{href:`/?${workspaceQuery(s)}`,label:"Today"}}
      context="Only use the boarding controls when the vehicle is parked." />
    <section className="panel stack"><h2>Bus boarding screen</h2>
      <p>Ask the transport office for the code for this bus. No personal phone number or list of riders is shown on the screen.</p>
      <p><Link href="/transport/board" className="button">Open boarding screen</Link></p>
      <p><Link href={`/transport/safety?${workspaceQuery(s)}`}>Transport safety guidance</Link></p>
    </section>
  </Chrome>;
  if(s.role==="principal") return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Transport oversight" parent={{href:`/?${workspaceQuery(s)}`,label:"Today"}}
      context="Aggregate service health without driver details, tracking coordinates or boarding records."/>
    <p><Link href={`/transport/safety?${workspaceQuery(s)}`}>Transport safety guidance</Link></p>
    <CommandCentre scope={s}/>
  </Chrome>;
  if(s.role==="faculty") {
    const [assigned,bus,choices,removed,noBuses]=await Promise.all([busSosDesk(s),myBus(s),busChoices(s),myStopRemoved(s),noBusDays(s.institution)]);
    return <Chrome user={user} current={s} section="/transport"><PageHeader title="My bus" parent={{href:`/?${workspaceQuery(s)}`,label:"Today"}}/><NoBusesToday days={noBuses}/><YourBus scope={s} data={bus} choices={choices} removed={removed} view={await busView(p.view)}
      base={`/transport?${workspaceQuery(s)}`} publicKey={await pushPublicKey()}/><SosDesk alerts={assigned}/></Chrome>;
  }
  if(s.role!=="transport" && s.role!=="student") notFound();
  return <Chrome user={user} current={s} section="/transport"><Framed fallback={<><PageHeader title={s.role==="transport"?"Transport office":"My bus"} parent={{href:`/?${workspaceQuery(s)}`,label:"Today"}} />
    <PageFrame label="Loading buses" shape="bus" /></>}><Shown p={p} s={s} /></Framed></Chrome>;
}

async function Shown({p,s}:{p:Record<string,string|undefined>;s:Scope}){
  const office=s.role==="transport";
  const [catalog,ops,active,devices,timeline,riderPrefs,incidents,notices,feedback,boardDevices,boardLog,boardingHistory,bus,busList,removed,noBuses,plan]=await Promise.all([transportCatalog(s),officeTripList(s),studentActiveTrip(s),transportDevices(s),studentTimeline(s),riderTransportPreferences(s),officeDisruptions(s),riderDisruptions(s),officeEtaFeedback(s),officeBoardingDevices(s),officeBoardingLog(s),riderBoardingHistory(s),office?null:myBus(s),office?[]:busChoices(s),office?false:myStopRemoved(s),noBusDays(s.institution),weekPlan(s)]);
  // The college's own bus list (no map positions needed): shown to students first, even before routes are on the map.
  // Live times join only when the bus runs as a published route and the student's active trip is on that route.
  const view=await busView(p.view), publicKey=office?null:await pushPublicKey();
  // The page already shows the running trip or the next pickup of the stop picked on a published route; an empty bus list above it would say the opposite.
  const pickup=Boolean(timeline||catalog?.routes.some(r=>r.id===catalog.choice?.route_id&&r.stops.some(t=>t.id===catalog.choice?.stop_id)));
  const yourBus=(liveHref:string|null)=>office||(!bus&&!removed&&!busList.length&&pickup)?null:<YourBus scope={s} data={bus} choices={busList} removed={removed} picked={pickup} view={view} base={`/transport?${workspaceQuery(s)}`}
    publicKey={publicKey} updatedAt={timeline?.observedAt??null}
    live={bus?.liveTrip&&timeline?.trip===bus.liveTrip?timeline.timeline:null} liveHref={liveHref}/>;
  // With a bus on the college list, the live map is the Map view; the Stops view already carries the live times.
  const showLiveMap=!bus||view==="map";
  const configuredTiles=process.env.NEXUS_TRANSPORT_TILE_TEMPLATE??"https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const tiles=process.env.NEXUS_TRANSPORT_TILES_ENABLED==="true" && /^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9/e_.{}-]+$/.test(configuredTiles) &&
    ["{z}","{x}","{y}"].every(x=>configuredTiles.includes(x)) ? configuredTiles : null;
  // Students before the college publishes a bus route: say so plainly instead of an empty route picker.
  if(!office && catalog && catalog.routes.length===0) return <>
    <PageHeader title="My bus" parent={{href:`/?${workspaceQuery(s)}`,label:"Today"}} context="Bus routes, stops and live bus tracking for your college." />
    {yourBus(null)}
    <section className="panel stack" aria-label="Bus routes not published yet">
      <h2>Bus routes aren’t published yet</h2>
      <p>Your college’s transport office hasn’t added its bus routes yet. When your route is published, you’ll choose your bus and pickup stop here, and see your bus live on trip days.</p>
      <p className="meta">Nothing to do for now. Questions about the college bus go to the transport office.</p>
    </section>
    <p className="nx-page-links"><Link className="button secondary" href={`/transport/safety?${workspaceQuery(s)}`}>Transport safety guidance</Link></p>
  </>;
  const choice=catalog?.choice;
  const selected=catalog?.routes.find(r=>r.id===choice?.route_id);
  const stop=selected?.stops.find(t=>t.id===choice?.stop_id);
  const [backup,oversight,sos,teachers,routeTeachers,accidents,replacements,maintenance,geometries,repairs]=await Promise.all([timeline?backupView(s,timeline.trip):null,
    transportOversight(s),busSosDesk(s),availableRouteTeachers(s),routeTeacherAssignments(s),officeAccidentResponses(s),riderReplacements(s),maintenanceDesk(s),transportStoredGeometry(s,catalog?.routes.map(r=>r.id)??[]),officeRepairTimeline(s)]);
  const firstRun=!office && Boolean(catalog) && !stop;
  // Transport office setup: the "Get buses running" checklist counts and any route drafts waiting to be published.
  const [setup,drafts]=office&&catalog?await Promise.all([routeSetupStatus(s),routeDrafts(s)]):[null,null];
  const noticeExpiries=notices.flatMap(n=>!n.expired&&n.expires_at?[n.expires_at.getTime()]:[]);
  return <>
    <PageHeader title={office?"Transport office":firstRun?"Choose your bus and stop":"My bus"} parent={timeline&&!firstRun?undefined:{href:`/?${workspaceQuery(s)}`,label:"Today"}}
      context={office?"Set up routes, their stops in order, buses and the weekly timetable.":firstRun
        ?"Pick your route and pickup stop below. You can change it for future trips."
        :timeline?undefined:"When your bus comes to your stop, and the way it goes."} />
    {!office && <NoBusesToday days={noBuses}/>}
    {yourBus(timeline&&!firstRun?"#bus-map-heading":null)}
    {!catalog && <p className="panel">Transport is not available for this department.</p>}
    {catalog && office && <p className="row nx-page-links"><Link className="button secondary" href={`/transport/safety?${workspaceQuery(s)}`}>Transport safety and crews</Link>
      <Link className="button secondary" href={`/transport/gps-check?${workspaceQuery(s)}`}>Fleet GPS check</Link>
      <Link className="button secondary" href={`/transport/buses?${workspaceQuery(s)}`}>Bus list</Link></p>}
    {catalog && plan && <WeekTrips current={s} plan={plan} skipped={noBuses} today={collegeDay()}/>}
    {catalog && office && <Part name="transport.today" what="today's trips" load={()=>CommandCentre({scope:s})}/>}
    {catalog && office && <Part name="transport.passes" what="bus passes" load={()=>OfficePasses({scope:s})}/>}
    {catalog && office && <Part name="transport.fleet" what="the list of buses" load={()=>FleetTable({scope:s})}/>}
    {catalog && office && <FleetImport institution={s.institution}/>}
    {catalog && office && <section className="panel stack">
      <h2>Transport setup</h2>
      {setup && <SetupProgress status={setup} query={workspaceQuery(s)}/>}
      <details><summary>Add a route</summary>
        <ActionForm action={transportAction} context={s} operation="create-route" label="Create route">
          <label>Route code<input name="code" required maxLength={30} /></label>
          <label>Route name<input name="title" required maxLength={120} /></label>
          <label>Direction<select name="direction"><option value="inbound">To campus</option><option value="outbound">From campus</option></select></label>
        </ActionForm>
      </details>
      <details><summary>Add a vehicle</summary>
        <ActionForm action={transportAction} context={s} operation="create-vehicle" label="Create vehicle">
          <label>Vehicle label<input name="title" required maxLength={80} /></label>
          <label>Seats<input name="seats" type="number" min={1} max={250} required /></label>
          <label>Permitted capacity<input name="capacity" type="number" min={1} max={300} required /></label>
        </ActionForm>
        {!!catalog.vehicles.length && <ul className="items">{catalog.vehicles.map(v=><li key={v.id}>{v.label} · {v.seat_capacity===null?"seats not added yet":`${v.seat_capacity} seats · ${v.permitted_capacity} riders permitted`}</li>)}</ul>}
      </details>
    </section>}
    {firstRun && <section className="panel stack" aria-label="Bus setup">
      <h2>Set up your first ride</h2>
      <p>Review the routes below, choose the stop you use, then save. A full route isn’t open to new riders.</p>
      <p className="meta">If none of these routes is yours, contact the transport office before choosing one.</p>
    </section>}
    {catalog && !office && !firstRun && <Part name="transport.my-bus" what="your bus today" load={()=>RiderMyBus({scope:s,live:Boolean(timeline)})}/>}
    {timeline && !firstRun && showLiveMap && <BusTimeline key={`${timeline.trip}:${timeline.boarded}:${backup?.opted??false}`} initial={timeline} institution={s.institution} tiles={tiles} backupOpted={Boolean(backup?.opted)} noticeExpiries={noticeExpiries} />}
    {catalog && !office && !firstRun && <section className="panel stack nx-slab nx-trip" aria-label="Next trip preference">
      <h2>Your bus and stop</h2>
      {selected && stop ? <p>{routeName(selected)} · {stop.label}</p> : <p className="empty-state">No bus or stop selected.</p>}
      <p className="meta">The times come from the timetable. On the day the bus can be a little early or late.</p>
      {active && <p><strong>{active.mode==="simulated"?"Simulated active trip":"Active trip"}</strong>: {active.route} · {active.vehicle} · {active.stop} at {wallTime(active.scheduled_at)} (scheduled)</p>}
      {active?.driver_phone && <p><a className="button" href={"tel:"+active.driver_phone.replace(/\s/g,"")}>Call driver{active.driver?` · ${active.driver}`:""}</a></p>}
    </section>}
    {!office && !firstRun && selected && stop && <Part name="transport.schedule" what="the timetable of your route" load={()=>RiderSchedule({scope:s,noBuses})}/>}
    {catalog && !office && !firstRun && <Part name="transport.route" what="the stops of your route" load={()=>RiderRoute({scope:s})}/>}
    {!office && !firstRun && selected && stop && process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED === "true" && <section className="panel stack" aria-labelledby="demo-pass">
      <h2 id="demo-pass">Fictional bus pass</h2>
      <p><strong>{active?.mode === "simulated" ? "Valid for this simulated trip" : "Not valid: no active simulated trip"}</strong></p>
      <p>{active?.mode === "simulated" ? `${active.route} · ${active.stop} · ${wallTime(active.scheduled_at)}` : `${routeName(selected)} · ${stop.label}`}</p>
      <p className="meta">Demonstration only. Not a real travel pass, payment receipt or boarding code.</p>
    </section>}
    {catalog && !office && !firstRun && <RiderPass scope={s}/>}
    {catalog && !office && !firstRun && <DisruptionRider current={s} notices={notices} trip={active?.id} replacements={replacements} fallbackExpiries={timeline?[]:noticeExpiries} />}
    {riderPrefs && !firstRun && <section className="panel stack"><h2>Bus alerts</h2>
      <ActionForm action={transportAction} context={s} operation="save-transport-prefs" label="Save bus alert preferences">
        <label>Notice language<select name="locale" defaultValue={riderPrefs.notice_language}><option value="en">English</option><option value="kn">ಕನ್ನಡ</option></select></label>
        <label><input name="arrivalReminders" type="checkbox" defaultChecked={riderPrefs.arrival_reminders}/> Show a pickup reminder in My Bus</label>
        <label><input name="phoneAlerts" type="checkbox" defaultChecked={riderPrefs.phone_alerts}/> Also request phone alerts when available</label>
      </ActionForm>
      <p className="meta">Service notices are always shown when available. For pickup reminders, turn on the My Bus option first. The separate phone option also needs enabled notifications and a connection; receipt on a phone is not confirmed here.</p>
    </section>}
    {catalog && !office && !firstRun && <RiderBoarding current={s} active={Boolean(timeline)} history={boardingHistory}/>}
    {timeline && boardingHistory.some(b=>b.trip===timeline.trip) && <section className="panel stack" aria-label="Bus assistance">
      <h2>Need help on the bus?</h2>
      <p>This records a request for college transport staff. It does not call emergency services. If you are in immediate danger, seek emergency assistance directly when safe.</p>
      <ActionForm action={transportAction} context={s} operation="bus-sos" label="Bus SOS"
        confirmation={timeline.mode==="simulated"?"This records a fictional SOS in the test environment.":"Confirm you need assistance from college transport staff."}
        confirmationTitle="Confirm bus SOS" confirmationLabel="Send bus SOS">
        {h("trip",timeline.trip)}
      </ActionForm>
    </section>}
    {timeline && backup && !firstRun && <section className="panel stack" aria-label="Optional backup location">
      <h2>Optional backup location</h2>
      <p>Off until you choose it. If the bus signal has gone quiet after boarding, you may share your phone’s position while this page is open. It estimates the bus location only, is not used to prove boarding, and is deleted when the trip ends or you withdraw.</p>
      <ActionForm action={transportAction} context={s} operation="backup-consent" label={backup.opted?"Withdraw location consent":"Allow backup for this trip"} secondary>
        {h("trip",timeline.trip)}{h("enabled",String(!backup.opted))}
      </ActionForm>

    </section>}
    {timeline?.position && <section className="panel stack"><h2>Was this ETA right?</h2>
      <ActionForm action={transportAction} context={s} operation="eta-feedback" label="Send ETA feedback" secondary>
        {h("trip",timeline.trip)}
        <label>Was the estimated time accurate?<select name="accurate"><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Short comment (optional)<input name="comment" maxLength={250}/></label>
      </ActionForm>
    </section>}
    {catalog?.routes.map(r=><section key={r.id} className="panel stack nx-route" id={`route-${r.id}`} tabIndex={-1} style={{scrollMarginBlock:"var(--space-9)"}} aria-label={routeName(r)}>
      <h2 style={{overflowWrap:"anywhere"}}>{routeName(r)}</h2>
      <p className="meta">{r.direction==="inbound"?"To campus":"From campus"} · {r.choice_locked?"Full for new riders":"Open to route choices"}</p>
      <RouteGeometry route={r} geometry={geometries.get(r.id)}/>
      {r.stops.length>0 && <ol className="items" aria-label="Ordered route stops">{r.stops.map(t=><li key={t.id} id={`stop-${r.id}-${t.id}`} tabIndex={-1} style={{scrollMarginBlock:"var(--space-9)"}}>{t.label} · +{t.offset} min from departure</li>)}</ol>}
      {r.schedules.length>0 ? <ul className="items">{r.schedules.map(t=><li key={t.id}>
        {day[t.day]} {wallTime(t.departure)} · {t.vehicle}
        {office && <details><summary>Retire<span className="sr-only"> {day[t.day]} {wallTime(t.departure)}</span></summary><ActionForm action={transportAction} context={s} operation="retire-schedule" label="Retire this service" secondary>{h("schedule",t.id)}
          <p>No new trips are made for it.</p>
          {t.trips.length>0 && <label className="row"><input type="checkbox" name="trips" value="cancel" defaultChecked/> Also cancel the {t.trips.length===1?"trip":`${t.trips.length} trips`} already made for {tripDays(t.trips)}. Riders are told.</label>}
          {t.trips.length>0 && <p className="meta">Only changing the time or the bus? Untick this. The {t.trips.length===1?"trip moves":"trips move"} to the service you add next.</p>}
        </ActionForm></details>}
      </li>)}</ul>:<p className="empty-state">No scheduled service yet.</p>}
      {office && <p className="row"><Link className="button secondary" href={`/transport/setup/map?${workspaceQuery(s)}&route=${r.id}#map-editor`}>
        {drafts?.get(r.id)?.draft?"Review the waiting map draft":r.stops.length?"Edit stops on the map":"Place stops on the map"}</Link></p>}
      {office && drafts?.get(r.id)?.draft && <p className="meta">A map draft with {drafts.get(r.id)!.draft!.stops.length} stops is waiting to be published. Riders still see the stops above.</p>}
      {office && <details><summary>Publish route stops</summary>
        <ActionForm action={transportAction} context={s} operation="publish-stops" label="Save ordered stop list">
          {h("route",r.id)}{h("expected",r.published_revision??0)}
          <p className="meta">One stop per line: stop name | latitude | longitude | minutes from departure. Start at minute 0.</p>
          <label>Stop list<textarea name="stopText" rows={5} required defaultValue={r.stops.map(t=>[t.label,t.lat,t.lon,t.offset].join(" | ")).join("\n")} /></label>
        </ActionForm>
      </details>}
      {office && r.published_revision && <details><summary>Schedule weekly service</summary>
        {catalog?.vehicles.length ? <ActionForm action={transportAction} context={s} operation="create-schedule" label="Save weekly service">
          {h("route",r.id)}
          <label>Vehicle<select name="vehicle" required defaultValue=""><option value="" disabled>Choose a vehicle</option>{catalog.vehicles.map(v=><option key={v.id} value={v.id}>{v.label}</option>)}</select></label>
          <label>Service day<select name="weekday">{day.slice(1).map((x,i)=><option key={x} value={i+1}>{x}</option>)}</select></label>
          <label>Departure (IST)<input name="departure" type="time" required /></label>
        </ActionForm>:<p>Add a vehicle to create a schedule.</p>}
      </details>}
      {office && <ActionForm action={transportAction} context={s} operation="lock-route" label={r.choice_locked?"Allow new riders":"Mark bus full"} secondary>
        {h("route",r.id)}{h("locked",String(!r.choice_locked))}
      </ActionForm>}
      {!office && (!r.choice_locked || choice?.route_id===r.id) && r.stops.length>0 &&
        <ActionForm action={transportAction} context={s} operation="student-choice" label="Save next trip choice">
          {h("route",r.id)}
          <label>Pickup stop<select name="stop" defaultValue={choice?.route_id===r.id?choice.stop_id:""} required>
            <option value="" disabled>Choose a stop</option>{r.stops.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
          </select></label>
        </ActionForm>}
    </section>)}
    {catalog && !firstRun && <LostItems scope={s}/>}
    {catalog && !office && !firstRun && <RiderSafety scope={s}/>}
    {/* Last on the page: a rider comes for the bus first. */}
    {catalog && !office && <p className="nx-page-links"><Link className="button secondary" href={`/transport/safety?${workspaceQuery(s)}`}>Transport safety guidance</Link></p>}
    {catalog && office && <OfficeOccupancy scope={s}/>}
    {catalog && office && <StopEvents scope={s} />}
    {catalog && office && <DisruptionOffice current={s} data={incidents} routes={catalog.routes} responses={accidents} />}
    {catalog && office && <BoardingOffice current={s} vehicles={catalog.vehicles} devices={boardDevices} log={boardLog}/> }
    {office && feedback.length>0 && <section className="panel stack"><h2>Recent ETA feedback</h2><ul className="items">
      {feedback.map(f=><li key={f.id}>{f.route} · {f.day} · {f.accurate?"Reported accurate":"Reported inaccurate"}{f.comment?` · ${f.comment}`:""}</li>)}
    </ul></section>}
    {catalog && office && <TransportOversight current={s} data={oversight} teachers={teachers} assignments={routeTeachers} routes={catalog.routes} maintenance={maintenance} vehicles={catalog.vehicles} repairs={repairs} />}
    {office && <SosDesk alerts={sos}/>}
    {catalog && office && <OfficeOperations current={s} catalog={catalog} ops={ops} devices={devices} />}
    {catalog && catalog.routes.length===0 && <p className="panel">No routes are available yet.</p>}
  </>;
}
