import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { indicatorsAction } from "../actions/indicators";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { indicatorCatalogue, indicatorDirection as direction, indicatorSets, type IndicatorSet } from "../../lib/indicators";
import { viewerLocale } from "../../lib/locale-format";

const stateLabel = { proposed: "Waiting for the principal", approved: "Approved", returned: "Returned", replaced: "Replaced by a later version" };

function Indicators({ set, label }: { set: IndicatorSet; label: string }) {
  return <>
    <ul className="items only-phone" aria-label={label}>{set.indicators.map(i => <li key={i.indicator} className="stack">
      <strong>{i.label} · target {direction[i.direction]} {i.target}%</strong><span className="meta">{i.definition}</span></li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={label}>
      <thead><tr><th scope="col">Indicator</th><th scope="col">Definition</th><th scope="col">Target</th></tr></thead>
      <tbody>{set.indicators.map(i => <tr key={i.indicator}><td>{i.label}</td><td>{i.definition}</td><td>{direction[i.direction]} {i.target}%</td></tr>)}</tbody>
    </table></div>
  </>;
}

export const metadata = { title: "Cohort indicators" };

/** LE-003: the office proposes the cohort indicators and targets; the principal approves or returns them. */
export default async function CohortIndicators({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin" && current.role !== "principal") notFound();
  const [sets, places] = await Promise.all([indicatorSets(current), workspaces(user.id)]);
  const timezone = places.find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: timezone });
  const query = workspaceQuery(current);
  const approved = sets.find(s => s.state === "approved"), waiting = sets.find(s => s.state === "proposed");
  const returned = sets[0]?.state === "returned" ? sets[0] : undefined;
  return <Chrome user={user} current={current} section="/indicators">
    <PageHeader title="Cohort indicators" parent={{ href: `/?${query}`, label: "Today" }}
      context="The academic indicators the principal tracks for each term and section, with their definitions and targets. The office proposes a version; the principal approves or returns it with a reason. Each indicator is computed from current records." />

    <section className="panel stack" aria-labelledby="approved-title">
      <h2 id="approved-title">Approved indicators</h2>
      {approved ? <>
        <p className="meta">Version {approved.version} · proposed by {approved.proposer} · approved by {approved.decider}{approved.decided_at ? ` on ${day.format(approved.decided_at)}` : ""} · {approved.reason}</p>
        <Indicators set={approved} label="Approved indicators" />
        {current.role === "principal" && <Link href={`/overview?${query}#cohort-title`}>See the cohort board</Link>}
      </> : <p className="empty-state">No indicators are approved yet. The cohort board shows enrolment only until a set is approved.</p>}
    </section>

    {waiting && <section className="panel stack" aria-labelledby="waiting-title">
      <h2 id="waiting-title">Waiting for the principal · version {waiting.version}</h2>
      <p className="meta">Proposed by {waiting.proposer} on {day.format(waiting.proposed_at)}{waiting.note ? ` · ${waiting.note}` : ""}</p>
      <Indicators set={waiting} label="Proposed indicators" />
      {current.role === "principal" && <ActionForm action={indicatorsAction} context={current} operation="indicators-decide" label="Record decision">
        <input type="hidden" name="set" value={waiting.id} />
        <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="returned">Return to the office</option></select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
      </ActionForm>}
    </section>}

    {current.role === "admin" && !waiting && <section className="panel stack" aria-labelledby="propose-title">
      <h2 id="propose-title">Propose indicators</h2>
      {returned && <p className="tag tag-attention">Version {returned.version} was returned by {returned.decider}: {returned.reason}</p>}
      <ActionForm action={indicatorsAction} context={current} operation="indicators-propose" label="Send to the principal">
        {Object.entries(indicatorCatalogue).map(([key, entry]) => {
          const prior = (returned ?? approved)?.indicators.find(i => i.indicator === key);
          return <fieldset key={key} className="stack"><legend>{entry.label}</legend>
            <p className="meta">{entry.definition} The target is {direction[entry.direction]} this value.</p>
            <label className="row"><input type="checkbox" name={`use:${key}`} defaultChecked={!!prior} /> Track {entry.label.toLowerCase()}</label>
            <label>Target (%)<input name={`target:${key}`} type="number" min={0} max={100} step={0.1} inputMode="decimal" defaultValue={prior?.target} /></label>
          </fieldset>;
        })}
        <label>Note for the principal (optional)<input name="note" maxLength={500} /></label>
      </ActionForm>
    </section>}

    <section className="panel stack" aria-labelledby="history-title">
      <h2 id="history-title">Versions</h2>
      {sets.length ? <ul className="items">{sets.map(s => <li key={s.id} id={`item-${s.id}`} className="stack">
        <div className="row spread"><strong>Version {s.version}</strong><span className={s.state === "proposed" || s.state === "returned" ? "tag tag-attention" : "tag"}>{stateLabel[s.state]}</span></div>
        <span className="meta">{s.indicators.map(i => `${i.label} ${direction[i.direction]} ${i.target}%`).join(" · ")}</span>
        <span className="meta">Proposed by {s.proposer} on {day.format(s.proposed_at)}{s.decider ? ` · decided by ${s.decider}${s.decided_at ? ` on ${day.format(s.decided_at)}` : ""}: ${s.reason}` : ""}</span>
      </li>)}</ul> : <p className="empty-state">No versions yet.</p>}
    </section>
  </Chrome>;
}
