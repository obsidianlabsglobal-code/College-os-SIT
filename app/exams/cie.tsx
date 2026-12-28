import { ActionForm } from "../forms";
import { cieAction } from "../actions/cie";
import { CIE_ROWS, CIE_TOTAL_WEIGHT, cieKinds, type CieCourse, type CiePlan } from "../../lib/cie";
import type { Scope } from "../../lib/scope";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";

// SA-015: internal assessment (CIE) components per course, beside the sittings on the examinations page.
function Components({ plan, label, when }: { plan: CiePlan; label: string; when: Intl.DateTimeFormat }) {
  const total = plan.components.reduce((sum, c) => sum + c.weight, 0);
  return <>
    <ul className="items only-phone" aria-label={label}>{plan.components.map(c => <li key={c.position} className="stack">
      <strong>{c.name}</strong>
      <span className="meta">{cieKinds[c.kind]} · out of {c.max_marks} marks · {c.weight}% of internal marks</span>
      {c.sitting && <span className="meta">Held in {c.sitting}{c.sitting_start ? ` · ${when.format(c.sitting_start)}` : ""}</span>}
    </li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={label}>
      <thead><tr><th scope="col">Component</th><th scope="col">Kind</th><th scope="col">Maximum marks</th><th scope="col">Weight</th><th scope="col">Sitting</th></tr></thead>
      <tbody>{plan.components.map(c => <tr key={c.position}><td>{c.name}</td><td>{cieKinds[c.kind]}</td><td>{c.max_marks}</td><td>{c.weight}%</td>
        <td>{c.sitting ? `${c.sitting}${c.sitting_start ? ` · ${when.format(c.sitting_start)}` : ""}` : "Not a sitting"}</td></tr>)}</tbody>
      <tfoot><tr><th scope="row">Total</th><td></td><td></td><td>{total}%</td><td></td></tr></tfoot>
    </table></div>
  </>;
}

export function CieSection({ current, courses, sittings, timezone }: { current: Scope; courses: CieCourse[];
  sittings: { id: string; offering_id: string; title: string }[]; timezone: string }) {
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: timezone });
  const shown = current.role === "student" ? courses.filter(c => c.approved) : courses;
  return <section className="panel stack" aria-labelledby="cie-title">
    <h2 id="cie-title">{current.role === "student" ? "How your internal marks are made up" : "Internal assessment components"}</h2>
    <p className="meta">{current.role === "student"
      ? "Which tests and tasks count in each subject, and how much each one is worth out of 100."
      : `The course teacher proposes the components; the department head approves or returns them. Weights must total ${CIE_TOTAL_WEIGHT}%. An approved set stays until a new version is approved.`}</p>
    {shown.length ? <ul className="items">{shown.map(c => <li key={c.offering_id} id={`item-${c.offering_id}`}><article aria-label={`Components for ${c.course} ${c.section}`} className="stack">
      <div className="row spread"><h3>{c.course} · {c.section} · {c.term}</h3>
        <span className={c.approved ? "tag" : "tag tag-attention"}>{c.approved ? `Approved · version ${c.approved.version}` : "No approved components yet"}</span></div>
      {c.approved && <>
        <Components plan={c.approved} label={`Approved components for ${c.course} ${c.section}`} when={when} />
        <p className="meta">Proposed by {c.approved.proposer} · approved by {c.approved.decider}{c.approved.decided_at ? ` on ${day.format(c.approved.decided_at)}` : ""}{c.approved.reason ? ` · ${c.approved.reason}` : ""}</p>
      </>}
      {c.proposed && <div className="stack">
        <h4>Waiting for the department head · version {c.proposed.version}</h4>
        <Components plan={c.proposed} label={`Proposed components for ${c.course} ${c.section}`} when={when} />
        <p className="meta">Proposed by {c.proposed.proposer} on {day.format(c.proposed.proposed_at)}{c.proposed.note ? ` · ${c.proposed.note}` : ""}</p>
        {c.can_decide && <ActionForm action={cieAction} context={current} operation="cie-decide" label="Record decision">
          <input type="hidden" name="plan" value={c.proposed.id} />
          <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="returned">Return to the teacher</option></select></label>
          <label>Reason (required when returning)<input name="reason" maxLength={500} /></label>
        </ActionForm>}
      </div>}
      {c.returned && <p className="tag tag-attention">Version {c.returned.version} was returned by {c.returned.decider}: {c.returned.reason}</p>}
      {c.can_propose && <details><summary className="touch">{c.approved ? "Propose a revised set" : "Propose components"}</summary>
        <ActionForm action={cieAction} context={current} operation="cie-propose" label="Send for approval">
          <input type="hidden" name="offering" value={c.offering_id} />
          {Array.from({ length: CIE_ROWS }, (_, i) => {
            const prior = (c.returned ?? c.approved)?.components[i];
            return <fieldset key={i} className="stack"><legend>Component {i + 1}{i > 0 ? " (optional)" : ""}</legend>
              <label>Name<input name={`c${i}-name`} maxLength={120} required={i === 0} defaultValue={prior?.name} /></label>
              <label>Kind<select name={`c${i}-kind`} defaultValue={prior?.kind ?? "written_test"}>{Object.entries(cieKinds).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              <label>Maximum marks<input name={`c${i}-max`} type="number" min={1} max={200} inputMode="numeric" defaultValue={prior?.max_marks} /></label>
              <label>Weight (%)<input name={`c${i}-weight`} type="number" min={1} max={100} inputMode="numeric" defaultValue={prior?.weight} /></label>
              <label>Held in sitting<select name={`c${i}-sitting`} defaultValue={prior?.sitting_id ?? ""}><option value="">Not a sitting</option>
                {sittings.filter(s => s.offering_id === c.offering_id).map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
            </fieldset>;
          })}
          <label>Note for the department head (optional)<input name="note" maxLength={500} /></label>
        </ActionForm></details>}
    </article></li>)}</ul> : <p className="empty-state">{current.role === "student" ? "Not decided yet. Your department head approves this for each subject." : "No courses to show."}</p>}
  </section>;
}
