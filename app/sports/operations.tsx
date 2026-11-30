import { sportsAction } from "../actions/sports";
import { ActionForm } from "../forms";
import { draftSportPlan, type Fixture, type Team } from "../../lib/sports";
import { eligibleResultShares, sportOperations, sportSharedResults } from "../../lib/sports-operations";
import type { Scope } from "../../lib/scope";
import styles from "./sports.module.css";
import { localeDateFormat } from "../../lib/locale-format";

const when = localeDateFormat({dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Kolkata"});
const labels: Record<string,string> = { requested:"Awaiting a decision", approved:"Approved",declined:"Declined",issued:"Checked out",returned:"Returned" };

export async function SportsOperations({ current, teams, fixtures }: { current: Scope; teams: Team[]; fixtures: Fixture[] }) {
  if (!["admin","faculty","hod"].includes(current.role)) return null;
  const admin=current.role==="admin";
  const coached=teams.filter(t=>t.coach_id===current.account);
  const ids=new Set(coached.map(t=>t.id));
  const future = fixtures.filter(f=>f.state==="scheduled" && f.starts_at>new Date() && (ids.has(f.home_team_id) || ids.has(f.away_team_id)));
  const [ops,shares,shareable]=await Promise.all([sportOperations(current),sportSharedResults(current),eligibleResultShares(current)]);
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
      {ops.kit.length ? <ul className="items">{ops.kit.map(k=><li key={k.id}><h3>{k.item}</h3><p>{k.team} · {labels[k.state]}</p>
        <p>{when.format(k.starts)} to {when.format(k.ends)}</p>{k.note && <p>{k.note}</p>}
        {admin && ["requested","approved","issued"].includes(k.state) && <ActionForm action={sportsAction} operation="kitmove" context={current} label="Save equipment status" secondary>
          <input type="hidden" name="id" value={k.id} />
          <label>Next step<select name="state">{k.state==="requested" ? <><option value="approved">Approve reservation</option><option value="declined">Decline request</option></>
            : k.state==="approved" ? <><option value="issued">Mark checked out</option><option value="declined">Cancel reservation</option></>
            : <option value="returned">Record return</option>}</select></label>
          {k.state==="issued" && <label>Returned condition<select name="condition"><option value="good">Good</option><option value="damaged">Damaged</option><option value="lost">Lost</option></select></label>}
          <label>Reason or condition<input name="note" maxLength={200} required /></label>
        </ActionForm>}
      </li>)}</ul> : <p>No team equipment requests.</p>}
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
      {ops.travel.length ? <ul className="items">{ops.travel.map(t=><li key={t.id}><h3>{t.destination}</h3>
        <p>{t.team} · {t.seats} seats · {labels[t.state]}</p><p>{when.format(t.depart_at)} to {when.format(t.return_at)}</p>
        {t.vehicle && <p>College vehicle: {t.vehicle}</p>}{t.note && <p>{t.note}</p>}
        {admin && t.state==="requested" && <ActionForm action={sportsAction} operation="traveldecide" context={current} label="Record travel decision" secondary>
          <input type="hidden" name="id" value={t.id} /><label>Decision<select name="state"><option value="approved">Approve trip</option><option value="declined">Decline request</option></select></label>
          <label>College vehicle (needed to approve)<select name="vehicle" defaultValue=""><option value="">Choose a vehicle</option>
            {ops.vehicles.filter(x=>x.seats>=t.seats).map(x=><option key={x.id} value={x.id}>{x.label} · {x.seats} seats</option>)}</select></label>
          <label>Reason<input name="note" required maxLength={200} /></label>
        </ActionForm>}
      </li>)}</ul> : <p>No travel requests.</p>}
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
      </li>)}</ul> : <p>No shared results.</p>}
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
      <label>Day for draft<input type="date" name="planDay" defaultValue={params.planDay} required /></label><button type="submit">Find draft times</button>
    </form>
    {params.plan==="draft" && (drafts?.length ? <ul className="items">{drafts.map(d=><li key={d.start.toISOString()}>Draft: {when.format(d.start)} to {when.format(d.end)}</li>)}</ul>
      : <p>No draft slots match. Check that the teams are entered in this league, then try another day or venue.</p>)}
  </section>;
}
