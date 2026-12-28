import type { Disclosure } from "../../lib/ip-disclosure";
import { disclosureLabel } from "../../lib/ip-disclosure";
import type { Scope } from "../../lib/scope";
import { ActionForm } from "../forms";
import { disclosureAction } from "../actions/ventures";
import { viewerLocale } from "../../lib/locale-format";

const yesNo = (value: boolean | null) => value === null ? "Not answered yet" : value ? "Yes" : "No";
const when = (date: Date) => date.toLocaleDateString(viewerLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

function Details({ d }: { d: Disclosure }) {
  return <>
    <p style={{ whiteSpace: "pre-wrap" }}>{d.description}</p>
    <dl className="stack">
      <div><dt>Already published or shown in public</dt><dd>{yesNo(d.prior_publication)}{d.publication_note ? ` · ${d.publication_note}` : ""}</dd></div>
      <div><dt>Funding source</dt><dd>{d.funding_source ?? "Not entered yet"}</dd></div>
      {d.filed_at && <div><dt>Filed</dt><dd>{when(d.filed_at)}</dd></div>}
    </dl>
    {d.assessment && <p><strong>Reviewer’s assessment:</strong> {d.assessment}</p>}
  </>;
}

function Inventors({ d, actor, removable }: { d: Disclosure; actor: Scope; removable: boolean }) {
  return <ul className="items" aria-label="Inventors">{d.inventors.map(person => <li key={person.account_id} className="row spread">
    <span><strong>{person.name}</strong> <span className="meta">· {person.filer ? "Filed by" : person.accepted ? "Co-inventor" : "Invitation pending"}</span></span>
    {removable && !person.filer && <ActionForm action={disclosureAction} context={actor} operation="remove" label={`Remove ${person.name}`} secondary>
      <input type="hidden" name="disclosure" value={d.id} /><input type="hidden" name="account" value={person.account_id} /></ActionForm>}
  </li>)}</ul>;
}

/** A disclosure as an inventor or invitee sees it. */
export function InventorDisclosure({ d, actor }: { d: Disclosure; actor: Scope }) {
  const hidden = <input type="hidden" name="disclosure" value={d.id} />;
  if (d.access === "invited") return <article aria-label={d.title} className="stack">
    <div className="row spread"><h3>{d.title}</h3><span className="tag tag-attention">Invitation</span></div>
    <p>{d.filer_name} named you as a co-inventor. You will see the disclosure once you accept.</p>
    <div className="row">
      <ActionForm action={disclosureAction} context={actor} operation="respond" label="Accept as co-inventor">{hidden}<input type="hidden" name="accept" value="true" /></ActionForm>
      <ActionForm action={disclosureAction} context={actor} operation="respond" label="Decline" secondary>{hidden}<input type="hidden" name="accept" value="" /></ActionForm>
    </div>
  </article>;
  const filer = d.access === "filer";
  const editable = d.state === "draft" || d.state === "returned";
  return <article aria-label={d.title} className="stack">
    <div className="row spread"><h3>{d.title}</h3><span className={d.state === "returned" ? "tag tag-attention" : "tag"}>{disclosureLabel[d.state]}</span></div>
    <Details d={d} />
    <Inventors d={d} actor={actor} removable={filer && editable} />
    {d.checks.length > 0 && <><h4>Still needed before you can file</h4>
      <ul className="items" aria-label="Still needed">{d.checks.map(check => <li key={check}>{check}</li>)}</ul></>}
    {filer && editable && <details><summary>Edit the disclosure</summary>
      <ActionForm action={disclosureAction} context={actor} operation="edit" label="Save disclosure">{hidden}
        <input type="hidden" name="revision" value={d.revision} />
        <label>Invention title<input name="title" required maxLength={160} defaultValue={d.title} /></label>
        <label>Description<textarea name="description" required maxLength={5000} rows={6} defaultValue={d.description ?? ""} /></label>
        <label>Was it already published, presented or shown in public?<select name="prior_publication" defaultValue={d.prior_publication === null ? "" : d.prior_publication ? "yes" : "no"}>
          <option value="">Not answered yet</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Where and when (if yes)<input name="publication_note" maxLength={1000} defaultValue={d.publication_note ?? ""} /></label>
        <label>Funding source<input name="funding_source" maxLength={300} defaultValue={d.funding_source ?? ""} placeholder="For example, None" /></label>
      </ActionForm></details>}
    {filer && editable && <details><summary>Name a co-inventor</summary>
      <ActionForm action={disclosureAction} context={actor} operation="invite" label="Send invitation">{hidden}
        <label>College email<input name="email" type="email" required maxLength={254} /></label></ActionForm></details>}
    {filer && editable && d.checks.length === 0 && <ActionForm action={disclosureAction} context={actor} operation="file" label="File for review"
      confirmation="File this disclosure? It goes privately to the principal for review and cannot be edited unless it is returned." confirmationTitle="File disclosure" confirmationLabel="File">
      {hidden}<input type="hidden" name="revision" value={d.revision} /></ActionForm>}
    {filer && !["protect", "release", "withdrawn"].includes(d.state) && <ActionForm action={disclosureAction} context={actor} operation="withdraw" label="Withdraw disclosure" secondary
      confirmation="Withdraw this disclosure? The principal will no longer be able to review it." confirmationTitle="Withdraw disclosure" confirmationLabel="Withdraw">{hidden}</ActionForm>}
    {d.access === "inventor" && editable && <ActionForm action={disclosureAction} context={actor} operation="leave" label="Leave this disclosure" secondary>{hidden}</ActionForm>}
  </article>;
}

/** A filed disclosure as the principal reviews it. Loading it records an audited read. */
export function ReviewerDisclosure({ d, actor }: { d: Disclosure; actor: Scope }) {
  const target = <><input type="hidden" name="disclosure" value={d.id} /><input type="hidden" name="revision" value={d.revision} /></>;
  return <article aria-label={d.title} className="stack">
    <div className="row spread"><h3>{d.title}</h3><span className={d.state === "filed" ? "tag tag-attention" : "tag"}>{disclosureLabel[d.state]}</span></div>
    <Details d={d} />
    <p className="meta">Inventors: {d.inventors.map(i => i.name).join(", ")}</p>
    {d.state === "filed" && <ActionForm action={disclosureAction} context={actor} operation="review" label="Start review">{target}</ActionForm>}
    {(d.state === "filed" || d.state === "under_review") && <details><summary>Record assessment and decision</summary>
      <ActionForm action={disclosureAction} context={actor} operation="decide" label="Record decision"
        confirmation="The inventors will see your assessment and decision." confirmationTitle="Record disclosure decision" confirmationLabel="Record">{target}
        <label>Decision<select name="decision" required defaultValue="">
          <option value="" disabled>Choose a decision</option><option value="protect">Recommend protection</option>
          <option value="release">Release to the inventors</option><option value="returned">Return for more information</option></select></label>
        <label>Assessment<textarea name="assessment" required maxLength={3000} rows={5} /></label></ActionForm></details>}
  </article>;
}
