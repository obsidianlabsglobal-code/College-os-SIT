import { sportsAction } from "../actions/sports";
import { ActionForm } from "../forms";
import { draftKnockoutDraw, draftSportPlan, draftTrainingPlan, type Fixture, type Team } from "../../lib/sports";
import { eligibleResultShares, externalOpponents, opponentCheckLabel, sportOperations, sportSharedResults } from "../../lib/sports-operations";
import type { Scope } from "../../lib/scope";
import styles from "./sports.module.css";
import { localeDateFormat } from "../../lib/locale-format";
import { collegeName } from "../../lib/campus-extra";
import { RequestBoard, RouteCard, type Family } from "../experience/campus-extra-charts";
import { Funnel } from "../experience/design-charts";

const when = localeDateFormat({dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Kolkata"});
const labels: Record<string,string> = { requested:"Awaiting a decision", approved:"Approved",declined:"Declined",issued:"Checked out",returned:"Returned" };

export async function SportsOperations({ current, teams, fixtures }: { current: Scope; teams: Team[]; fixtures: Fixture[] }) {
  if (!["admin","faculty","hod"].includes(current.role)) return null;
  const admin=current.role==="admin";
  const coached=teams.filter(t=>t.coach_id===current.account);
  const ids=new Set(coached.map(t=>t.id));
  const future = fixtures.filter(f=>f.state==="scheduled" && f.starts_at>new Date() && (ids.has(f.home_team_id) || ids.has(f.away_team_id)));
  const [ops,shares,shareable,college]=await Promise.all([sportOperations(current),sportSharedResults(current),eligibleResultShares(current),collegeName(current)]);
  // Rows 209 and 313: the requests as a board by state, and how far they got (every request counts once, at its current state).
  const kitColumns:{key:string;family:Family}[]=[{key:"requested",family:"apricot"},{key:"approved",family:"sky"},{key:"issued",family:"lavender"},{key:"returned",family:"mint"},{key:"declined",family:"rose"}];
  const kitIn=(...states:string[])=>ops.kit.filter(k=>states.includes(k.state)).length;
  if (!admin && coached.length===0) return null;
  const teamOptions=coached.map(t=><option key={t.id} value={t.id}>{t.name}</option>);
  return <>
    <section className="panel stack" aria-labelledby="sports-kit-title">
      <h2 id="sports-kit-title">Team equipment</h2>
      {coached.length>0 && (ops.equipment.length>0 ? <details><summary>Request equipment</summary>
        <ActionForm action={sportsAction} operation="kit" context={current} label="Request equipment">
          <label>Team<select name="team" required>{teamOptions}</select></label>
          <label>Equipment<select name="resource" required>{ops.equipment.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label>Needed from<input name="start" type="datetime-local" required /></label>
          <label>Return by<input name="end" type="datetime-local" required /></label>
          <p className="meta">Requests that overlap a time below are refused. Pick a free time.</p>
        </ActionForm></details> : <p>The office has not listed equipment for reservation.</p>)}
      {ops.held.length>0 && <details><summary>Times when equipment is already taken</summary><ul className="items">{ops.held.map((h,n)=>
        <li key={n} className="meta">{h.item} · taken {when.format(h.starts)} to {when.format(h.ends)}</li>)}</ul></details>}
      <RequestBoard title="Resource sheet: requests by state" columns={kitColumns.map(c=>({key:c.key,title:labels[c.key],family:c.family,
        cards:ops.kit.filter(k=>k.state===c.key).map(k=>({id:`kit-${k.id}`,title:k.item,meta:`${k.team} · ${when.format(k.starts)}`}))}))} />
      {ops.kit.length>0 && <Funnel title="How far the requests got" stages={[{label:"asked",value:ops.kit.length},{label:"approved",value:kitIn("approved","issued","returned")},
        {label:"checked out",value:kitIn("issued","returned")},{label:"back in the store",value:kitIn("returned")}]} />}
      {ops.kit.length>0 && <p className="meta">Shares are of all {ops.kit.length} {ops.kit.length===1?"request":"requests"} shown here (the latest 100{admin?"":" for teams you coach"}), each counted at its current state: {kitIn("requested")} still {kitIn("requested")===1?"waits":"wait"} for a decision and {kitIn("declined")} {kitIn("declined")===1?"was":"were"} declined or cancelled.</p>}
      {ops.kit.length ? <ul className="items">{ops.kit.map(k=><li key={k.id} id={`kit-${k.id}`}><h3>{k.item}</h3><p>{k.team} · {labels[k.state]}</p>
        <p>{when.format(k.starts)} to {when.format(k.ends)}</p>{k.note && <p>{k.note}</p>}
        {admin && ["requested","approved","issued"].includes(k.state) && <ActionForm action={sportsAction} operation="kitmove" context={current} label="Save equipment status" secondary>
          <input type="hidden" name="id" value={k.id} />
          <label>Next step<select name="state">{k.state==="requested" ? <><option value="approved">Approve reservation</option><option value="declined">Decline request</option></>
            : k.state==="approved" ? <><option value="issued">Mark checked out</option><option value="declined">Cancel reservation</option></>
            : <option value="returned">Record return</option>}</select></label>
          {k.state==="issued" && <label>Returned condition<select name="condition"><option value="good">Good</option><option value="damaged">Damaged</option><option value="lost">Lost</option></select></label>}
          <label>Reason or condition<input name="note" maxLength={200} required /></label>
        </ActionForm>}
      </li>)}</ul> : <p className="empty-state">No team equipment requests.</p>}
    </section>
    <section className="panel stack" aria-labelledby="sports-travel-title">
      <h2 id="sports-travel-title">Competition travel</h2>
      {future.length>0 && <details><summary>Request travel for a fixture</summary>
        <ActionForm action={sportsAction} operation="travel" context={current} label="Request travel">
          <label>Travelling team<select name="team" required>{teamOptions}</select></label>
          <label>Fixture<select name="fixture" required>{future.map(f=><option key={f.id} value={f.id}>{f.home} v {f.away} · {when.format(f.starts_at)}</option>)}</select></label>
          <label>Destination<input name="destination" maxLength={200} required /></label>
          <label>Seats<input type="number" name="seats" min="1" max="100" required /></label>
          <label>Depart at<input type="datetime-local" name="start" required /></label>
          <label>Return at<input type="datetime-local" name="end" required /></label>
          <p className="meta">The sports office reviews your request and, if it approves, assigns one of the college&apos;s own vehicles. Nothing is booked with outside companies.</p>
        </ActionForm></details>}
      {ops.travel.length ? <ul className="items">{ops.travel.map(t=><li key={t.id} id={`item-${t.id}`}><RouteCard title={t.destination} tag={labels[t.state]} tone={t.state==="requested"?"attention":"calm"}
        from={{label:"From",place:college ?? "The college",time:`Leaves ${when.format(t.depart_at)}`}} to={{label:"To",place:t.destination,time:`Back ${when.format(t.return_at)}`}}
        facts={[["Squad",`${t.seats} seats`],["Vehicle",t.vehicle ?? (t.state==="requested"?"Office assigns on approval":"None assigned")]]}>
        <p>{t.team} · {t.seats} seats · {labels[t.state]}</p><p>{when.format(t.depart_at)} to {when.format(t.return_at)}</p>
        {t.vehicle && <p>College vehicle: {t.vehicle}</p>}{t.note && <p>{t.note}</p>}
        {admin && t.state==="requested" && <ActionForm action={sportsAction} operation="traveldecide" context={current} label="Record travel decision" secondary>
          <input type="hidden" name="id" value={t.id} /><label>Decision<select name="state"><option value="approved">Approve trip</option><option value="declined">Decline request</option></select></label>
          <label>College vehicle (needed to approve)<select name="vehicle" defaultValue=""><option value="">Choose a vehicle</option>
            {ops.vehicles.filter(x=>x.seats>=t.seats).map(x=><option key={x.id} value={x.id}>{x.label} · {x.seats} seats</option>)}</select></label>
          <label>Reason<input name="note" required maxLength={200} /></label>
        </ActionForm>}
      </RouteCard></li>)}</ul> : <p className="empty-state">No travel requests.</p>}
    </section>
    {admin && <section className="panel stack" aria-labelledby="sports-sharing-title">
      <h2 id="sports-sharing-title">Intercollege result sharing</h2>
      <p className="meta">Only the teams and confirmed score are shared. The other sports office must ask for each result. No names of players or staff are included.</p>
      <ActionForm action={sportsAction} operation="invite" context={current} label="Generate an invitation to receive a result" secondary />
      {shareable.length>0 && <details><summary>Share a verified result</summary>
        <ActionForm action={sportsAction} operation="share" context={current} label="Share result">
          <label>Verified fixture<select name="fixture" required>{shareable.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Invitation from the other sports office<input name="code" autoComplete="off" minLength={32} maxLength={32} required /></label>
        </ActionForm></details>}
      {shares.length ? <ul className="items">{shares.map(s=><li key={s.id}><h3>{s.fixture_label}</h3><p>{s.result_label} · {s.direction} · {when.format(s.submitted_at)}</p>
        <ActionForm action={sportsAction} operation="revoke" context={current} label="Stop sharing" secondary><input type="hidden" name="id" value={s.id} /></ActionForm>
      </li>)}</ul> : <p className="empty-state">No shared results.</p>}
    </section>}
  </>;
}

type Pick = { id:string; name:string };
export async function SportsPlanner({current, params, tournaments, teams, venues, staff}: {
  current:Scope; params:Record<string,string|undefined>; tournaments:Pick[]; teams:Pick[]; venues:Pick[]; staff:Pick[];
}) {
  if (current.role!=="admin" || !tournaments.length) return null;
  const drafts = params.plan === "draft" ? await draftSportPlan(current,{tournament:params.planEvent,home:params.planHome,away:params.planAway,
    venue:params.planVenue,official:params.planOfficial,day:params.planDay}) : null;
  return <section className="panel stack" aria-labelledby="sports-plan-title">
    <h2 id="sports-plan-title">Fixture planning assistant</h2>
    <p className="meta">Find up to three one-hour slots using the current timetable and venue bookings. Nothing is scheduled until the office confirms.</p>
    <form className={styles.filters} method="get" action="/sports" aria-label="Draft fixture times">
      <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
      <input type="hidden" name="plan" value="draft" />
      {([
        ["planEvent","League",tournaments],["planHome","Home team for draft",teams],["planAway","Away team for draft",teams],
        ["planVenue","Venue for draft",venues],["planOfficial","Official for draft",staff],
      ] as const).map(([key,label,options])=><label key={key}>{label}<select name={key} defaultValue={params[key]??""} required>
        <option value="">Choose</option>{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
      </select></label>)}
      <label>Day for draft<input type="date" name="planDay" defaultValue={params.planDay} required /></label><button className="button secondary" type="submit">Find draft times</button>
    </form>
    {params.plan==="draft" && (drafts?.length ? <ul className="items">{drafts.map(d=><li key={d.start.toISOString()}>Draft: {when.format(d.start)} to {when.format(d.end)}</li>)}</ul>
      : <p className="empty-state">No draft slots match. Check that the teams are entered in this league, then try another day or venue.</p>)}
  </section>;
}

/** SP-021: the office verifies an external opponent before it can be scheduled; the record stays with this office. */
export async function ExternalOpponents({ current }: { current: Scope }) {
  const opponents = await externalOpponents(current);
  if (!opponents.length) return null;
  const pending = opponents.filter(o => !o.method);
  return <details><summary>External opponents ({pending.length} to verify)</summary>
    <p className="meta">A college that is not on NEXUS can be scheduled only after the sports office records how it confirmed the team. Results against it stay inside this college unless you share one by invitation.</p>
    <ul className="items">{opponents.map(o => <li key={o.id}><article aria-label={`External opponent ${o.name}`} className="stack">
      <h3>{o.name}</h3>
      {o.method ? <p className="meta">Verified: {o.institution_name} · {o.contact_role} · {opponentCheckLabel[o.method]} · by {o.verified_by} · {when.format(o.verified_at!)}</p>
        : <ActionForm action={sportsAction} operation="opponent" context={current} label="Record verification" secondary>
          <input type="hidden" name="team" value={o.id} />
          <label>College name<input name="opponent_college" required maxLength={200} /></label>
          <label>Contact’s role at that college<input name="contact_role" required maxLength={120} placeholder="Physical Education Director" /></label>
          <label>How the college confirmed this team<select name="method" required>{Object.entries(opponentCheckLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        </ActionForm>}
    </article></li>)}</ul>
  </details>;
}

/** SP-022: the office previews the first-round draw, with seeds and byes, before publishing. */
export async function DrawPreview({ current, tournament }: { current: Scope; tournament: string }) {
  const draw = await draftKnockoutDraw(current, tournament);
  if (!draw) return <p className="meta">Enter 2 to 32 teams to see the draft draw.</p>;
  const name = (e: { name: string; seed: number | null }) => e.seed ? `${e.name} (seed ${e.seed})` : e.name;
  return <div className="stack"><h4>Draft first round</h4>
    <p className="meta">A preview only. Publishing the bracket creates these matches.</p>
    <ul className="items">{draw.pairs.map(p => <li key={p.position}>{p.away ? `${name(p.home)} v ${name(p.away)}` : `${name(p.home)} · bye to the next round`}</li>)}</ul>
  </div>;
}

/** SP-022: a read-only training plan for a coach's team (or any team, for the office). Nothing is published here. */
export async function TrainingPlanner({ current, params, teams, venues }: {
  current: Scope; params: Record<string, string | undefined>; teams: Pick[]; venues: Pick[];
}) {
  if (!teams.length || !venues.length) return null;
  const drafts = params.tp === "draft" ? await draftTrainingPlan(current, { team: params.tpTeam, venue: params.tpVenue, from: params.tpFrom,
    days: params.tpDays, minutes: params.tpMinutes, sessions: params.tpSessions }) : null;
  return <section className="panel stack" aria-labelledby="sports-training-plan-title">
    <h2 id="sports-training-plan-title">Training plan assistant</h2>
    <p className="meta">Suggests up to one session a day when the venue is free and the squad has no class, exam, fixture or training. Nothing is published until the coach publishes a session.</p>
    <form className={styles.filters} method="get" action="/sports" aria-label="Draft a training plan">
      <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
      <input type="hidden" name="tp" value="draft" />
      <label>Team to plan<select name="tpTeam" defaultValue={params.tpTeam ?? ""} required><option value="">Choose</option>
        {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <label>Training venue<select name="tpVenue" defaultValue={params.tpVenue ?? ""} required><option value="">Choose</option>
        {venues.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
      <label>First day<input type="date" name="tpFrom" defaultValue={params.tpFrom} required /></label>
      <label>Days to cover<input type="number" name="tpDays" min={1} max={14} defaultValue={params.tpDays ?? 7} required /></label>
      <label>Session length in minutes<input type="number" name="tpMinutes" min={30} max={240} defaultValue={params.tpMinutes ?? 90} required /></label>
      <label>Sessions wanted<input type="number" name="tpSessions" min={1} max={7} defaultValue={params.tpSessions ?? 3} required /></label>
      <button className="button secondary" type="submit">Draft training plan</button>
    </form>
    {params.tp === "draft" && (drafts?.length ? <ul className="items">{drafts.map(d => <li key={d.start.toISOString()}>Draft session: {when.format(d.start)} to {when.format(d.end)}</li>)}</ul>
      : <p className="empty-state">No free sessions found. Try other days, a shorter session or another venue.</p>)}
  </section>;
}
