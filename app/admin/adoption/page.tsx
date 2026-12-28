import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome, roleLabels } from "../../chrome";
import { ActionForm } from "../../forms";
import { adoptionAction } from "../../actions/adoption";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { adoptionAreas, adoptionChoices, adoptionOffice, areaLabels, choiceLabels, type AdoptionDecision } from "../../../lib/adoption";
import { localeDateFormat } from "../../../lib/locale-format";

const when = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const day = (iso: string) => when.format(new Date(`${iso}T00:00:00+05:30`));
const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
const status = (d: AdoptionDecision) => d.confirmed_at ? `Confirmed by ${d.owner} on ${when.format(d.confirmed_at)}` : `Awaiting ${d.owner} to confirm`;

export const metadata = { title: "App use in the college" };

// ID-013: the office records how NEXUS fits each area of college work, with the owner who agrees, and tracks staff
// training and help requests.
export default async function Adoption({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const data = await adoptionOffice(current);
  if (!data) notFound();
  const query = workspaceQuery(current);
  const todayIso = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());
  const inForce = adoptionAreas.map(area => [area, data.decisions.find(d => d.area === area && d.current)] as const);
  const history = data.decisions.filter(d => !d.current);
  const sessions = [...Map.groupBy(data.invitations, i => i.session_id)];
  const staffLabel = (roles: string[]) => roles.map(r => roleLabels[r as keyof typeof roleLabels] ?? r).join(", ");
  return <Chrome user={user} current={current} section="/admin">
    <PageHeader title="App use in the college" parent={{ href: `/admin/pilot-health?${query}`, label: "Setup progress" }}
      context="Decide with each area's owner whether NEXUS replaces the current system, works with it, sits beside it, or waits. Record staff training and answer staff questions." />

    <section className="panel stack" aria-labelledby="areas-title">
      <h2 id="areas-title">Decisions by area</h2>
      <p className="meta">{inForce.filter(([, d]) => d).length} of {adoptionAreas.length} areas decided · {inForce.filter(([, d]) => d?.confirmed_at).length} confirmed by their owner.
        The owner confirms from their own account on their App use in the college page.</p>
      <ul className="items only-phone">{inForce.map(([area, d]) => <li key={area}><article aria-label={areaLabels[area]} className="stack">
        <div className="row spread"><h3>{areaLabels[area]}</h3>{d ? <span className="tag">{d.confirmed_at ? "Confirmed" : "Awaiting owner"}</span> : <span className="meta">Not decided</span>}</div>
        {d && <><p><strong>{choiceLabels[d.choice]}</strong>{d.current_system && <> · current system: {d.current_system}</>}</p>
          <p className="meta">Owner {d.owner} · {d.reason}</p>
          <p className="meta">{status(d)}</p></>}
      </article></li>)}</ul>
      <div className="only-laptop table-scroll"><table>
        <thead><tr><th scope="col">Area</th><th scope="col">Decision</th><th scope="col">Current system</th><th scope="col">Owner</th><th scope="col">Reason</th><th scope="col">Status</th></tr></thead>
        <tbody>{inForce.map(([area, d]) => <tr key={area}><th scope="row">{areaLabels[area]}</th>
          {d ? <><td>{choiceLabels[d.choice]}</td><td>{d.current_system ?? "—"}</td><td>{d.owner}</td><td>{d.reason}</td><td>{status(d)}</td></>
            : <td colSpan={5}>Not decided</td>}</tr>)}</tbody>
      </table></div>
      {history.length > 0 && <details><summary className="touch">Earlier decisions ({history.length})</summary>
        <ul className="items">{history.map(d => <li key={d.id}><strong>{areaLabels[d.area]}</strong> · version {d.version} · {choiceLabels[d.choice]}
          <span className="meta"> · owner {d.owner} · recorded by {d.decided_by} on {when.format(d.decided_at)} · {d.confirmed_at ? "confirmed" : "not confirmed"} · {d.reason}</span></li>)}</ul>
      </details>}
      <details><summary className="touch">Record a decision</summary>
        <p className="meta">A new decision for an area replaces the one in force; the earlier one stays in the history and the owner confirms the new one.</p>
        <ActionForm action={adoptionAction} context={current} operation="decide" label="Record decision">
          <label>Area of college work<select name="area" required defaultValue="">
            <option value="" disabled>Choose an area</option>
            {adoptionAreas.map(a => <option key={a} value={a}>{areaLabels[a]}</option>)}
          </select></label>
          <label>What NEXUS does there<select name="choice" required defaultValue="">
            <option value="" disabled>Choose a decision</option>
            {adoptionChoices.map(c => <option key={c} value={c}>{choiceLabels[c]}</option>)}
          </select></label>
          <label>Current system (optional)<input name="system" maxLength={120} placeholder="e.g. paper register, spreadsheet" /></label>
          <label>Owner who agrees<select name="owner" required defaultValue="">
            <option value="" disabled>Choose a staff member</option>
            {data.staff.map(s => <option key={s.id} value={s.id}>{s.name} · {staffLabel(s.roles)}</option>)}
          </select></label>
          <label>Reason<textarea name="reason" required maxLength={500} /></label>
        </ActionForm>
      </details>
    </section>

    <section className="panel stack" aria-labelledby="training-title">
      <h2 id="training-title">Staff training</h2>
      {sessions.length ? <ul className="items">{sessions.map(([id, rows]) => <li key={id}><article aria-label={rows[0].topic} className="stack">
        <h3>{rows[0].topic}</h3>
        <p className="meta">{day(rows[0].held_on)} · run by {rows[0].run_by} · {rows.filter(r => r.attendance === "attended").length} of {rows.length} attended</p>
        <ul className="items">{rows.map(r => <li key={r.member_id} className="stack">
          <span>{r.member} <span className="meta">· {r.attendance === "attended" ? "Attended" : r.attendance === "missed" ? "Missed" : "Not marked yet"}</span></span>
          <ActionForm action={adoptionAction} context={current} operation="attendance" label={`Save attendance for ${r.member}`} secondary>
            {hidden("session", id)}{hidden("member", r.member_id)}
            <label>Attendance<select name="attendance" required defaultValue={r.attendance ?? ""}>
              <option value="" disabled>Choose</option><option value="attended">Attended</option><option value="missed">Missed</option>
            </select></label>
          </ActionForm>
        </li>)}</ul>
      </article></li>)}</ul> : <p className="empty-state">No training sessions recorded yet.</p>}
      <details><summary className="touch">Record a training session</summary>
        <ActionForm action={adoptionAction} context={current} operation="session" label="Record session">
          <label>Topic<input name="topic" required maxLength={160} placeholder="e.g. Taking attendance in NEXUS" /></label>
          <label>Date<input name="day" type="date" required defaultValue={todayIso} /></label>
          <label>Who ran it<input name="runBy" required maxLength={120} /></label>
          <fieldset><legend>Who it was for</legend>{data.staff.map(s =>
            <label key={s.id}><input type="checkbox" name="members" value={s.id} /> {s.name} <span className="meta">· {staffLabel(s.roles)}</span></label>)}</fieldset>
        </ActionForm>
      </details>
    </section>

    <section className="panel stack" aria-labelledby="help-title">
      <h2 id="help-title">Help requests from staff</h2>
      {data.requests.length ? <ul className="items">{data.requests.map(r => <li key={r.id} id={`item-${r.id}`}><article aria-label={`Request from ${r.requester}`} className="stack">
        <p><strong>{r.requester}</strong> <span className="meta">· {when.format(r.created_at)}</span></p>
        <p>{r.body}</p>
        {r.answer ? <p className="meta">Answered by {r.answered_by} on {when.format(r.answered_at!)}: {r.answer}</p>
          : <ActionForm action={adoptionAction} context={current} operation="answer" label={`Send reply to ${r.requester}`}>
            {hidden("request", r.id)}
            <label>Reply<textarea name="answer" required maxLength={300} /></label>
          </ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No help requests yet.</p>}
      <p className="meta">Staff raise requests on their <Link href={`/adoption?${query}`}>App use in the college page</Link>.</p>
    </section>
  </Chrome>;
}
