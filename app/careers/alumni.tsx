import { ActionForm } from "../forms";
import { industryAction } from "../actions/industry";
import { alumniKindLabel, alumniOfferLabel, alumniOffers, alumniRecords, alumniRequestLabel, alumniRequests } from "../../lib/alumni";
import type { Scope } from "../../lib/scope";

// CR-026: alumni mentoring and projects on the Careers page.
export async function StudentAlumni({ actor }: { actor: Scope }) {
  const offers = await alumniOffers(actor);
  return <section className="panel stack" aria-labelledby="alumni-title">
    <h2 id="alumni-title">Alumni mentoring and projects</h2>
    <p className="meta">Offers from alumni who agreed to be contacted, approved by the office. The office approves each pairing; an alum’s email appears only if they agreed to share it.</p>
    {offers.length ? <ul className="items">{offers.map(o => <li key={o.id}><article aria-label={o.title} className="stack">
      <div className="row spread"><h3>{o.title}</h3><span className="tag">{o.my_state ? alumniRequestLabel[o.my_state] : alumniKindLabel[o.kind]}</span></div>
      <p className="meta">{alumniKindLabel[o.kind]} · {o.alum}, batch of {o.batch} · {o.areas}{o.open ? ` · ${o.places_left} ${o.places_left === 1 ? "place" : "places"} left` : " · Closed"}</p>
      <p className="prose-text">{o.summary}</p>
      {o.decision_note && <p><strong>Office note:</strong> {o.decision_note}</p>}
      {o.my_state === "approved" && (o.email ? <p>Contact: <a href={`mailto:${o.email}`}>{o.email}</a></p>
        : <p className="meta">The office will introduce you; this alum did not agree to share an email.</p>)}
      {o.open && (!o.my_state || o.my_state === "withdrawn") && o.places_left > 0 && <details><summary>Ask to be paired</summary>
        <ActionForm action={industryAction} context={actor} operation="alumni-request" label="Send request to the office">
          <input type="hidden" name="offer" value={o.id} />
          <label>Why you are interested<textarea name="note" required maxLength={600} /></label></ActionForm></details>}
      {(o.my_state === "requested" || o.my_state === "approved") && <ActionForm action={industryAction} context={actor} operation="alumni-request-withdraw"
        label="Withdraw request" secondary><input type="hidden" name="offer" value={o.id} /></ActionForm>}
    </article></li>)}</ul> : <p className="empty-state">No alumni offers right now.</p>}
  </section>;
}

export async function OfficeAlumni({ actor }: { actor: Scope }) {
  const [records, requests] = await Promise.all([alumniRecords(actor), alumniRequests(actor)]);
  const consenting = records.filter(r => r.consent_contact && !r.withdrawn);
  return <section className="panel stack" aria-labelledby="office-alumni-title">
    <h2 id="office-alumni-title">Alumni</h2>
    <p className="meta">Alumni are records the office keeps with the consent they gave. Students never see an email unless the alum agreed and you approved the pairing.</p>
    <details><summary>Record an alum</summary>
      <ActionForm action={industryAction} context={actor} operation="alumni-add" label="Record alum">
        <label>Name<input name="name" required maxLength={140} /></label>
        <label>Graduation year<input name="batch" type="number" min={1950} max={2100} required /></label>
        <label>Areas they can help with<input name="areas" required maxLength={300} /></label>
        <label>Email (office only unless they agree to share it)<input name="email" type="email" maxLength={254} /></label>
        <label className="row"><input type="checkbox" name="consentContact" /> They agreed to be contacted by students through the office</label>
        <label className="row"><input type="checkbox" name="consentShareEmail" /> They agreed to share their email with students they are paired with</label>
        <label>Date consent was given<input name="consentOn" type="date" /></label>
      </ActionForm></details>
    {consenting.length > 0 && <details><summary>Add a mentoring or project offer</summary>
      <ActionForm action={industryAction} context={actor} operation="offer-create" label="Save offer as draft">
        <label>Alum<select name="alumni" required defaultValue={consenting[0].id}>{consenting.map(r => <option key={r.id} value={r.id}>{r.name} ({r.batch})</option>)}</select></label>
        <label>Kind<select name="kind" defaultValue="mentoring"><option value="mentoring">Mentoring</option><option value="project">Project</option></select></label>
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>What it involves<textarea name="summary" required maxLength={2000} /></label>
        <label>Places<input name="capacity" type="number" min={1} max={20} defaultValue={2} required /></label>
      </ActionForm></details>}
    {records.length ? <ul className="items">{records.map(r => <li key={r.id}><article aria-label={`Alum ${r.name}`} className="stack">
      <div className="row spread"><h3>{r.name}</h3><span className={r.consent_contact ? "tag" : "tag tag-attention"}>
        {r.withdrawn ? "Consent withdrawn" : r.consent_contact ? "Agreed to be contacted" : "No consent recorded"}</span></div>
      <p className="meta">Batch of {r.batch} · {r.areas}{r.email ? ` · ${r.email}` : ""}{r.consent_share_email ? " · Email may be shared with paired students" : ""}
        {r.consent_recorded_on ? ` · Consent given ${r.consent_recorded_on}` : ""}</p>
      {r.offers.length > 0 && <ul className="items" aria-label={`Offers from ${r.name}`}>{r.offers.map(o => <li key={o.id} className="row spread">
        <span>{alumniKindLabel[o.kind]}: {o.title} <span className="meta">· {o.approved} of {o.capacity} paired</span></span>
        <span className="row"><span className={o.state === "draft" ? "tag tag-attention" : "tag"}>{alumniOfferLabel[o.state]}</span>
          {o.state === "draft" && <ActionForm action={industryAction} context={actor} operation="offer-approve" label={`Approve the offer ${o.title}`}>
            <input type="hidden" name="offer" value={o.id} /></ActionForm>}
          {o.state !== "closed" && <ActionForm action={industryAction} context={actor} operation="offer-close" label={`Close the offer ${o.title}`} secondary>
            <input type="hidden" name="offer" value={o.id} /></ActionForm>}</span>
      </li>)}</ul>}
      {r.consent_contact && !r.withdrawn && <ActionForm action={industryAction} context={actor} operation="alumni-withdraw-consent" label="Record consent withdrawal" secondary
        confirmation="Their offers close, waiting requests are declined and their email is hidden from paired students." confirmationTitle="Record that this alum withdrew consent?"
        confirmationLabel="Record withdrawal"><input type="hidden" name="alumni" value={r.id} /></ActionForm>}
    </article></li>)}</ul> : <p className="empty-state">No alumni recorded yet.</p>}
    <h3>Pairing requests</h3>
    {requests.length ? <ul className="items">{requests.map(q => <li key={`${q.offer_id}:${q.student_id}`}><article aria-label={`${q.student} · ${q.title}`} className="stack">
      <div className="row spread"><h4>{q.student} · {q.title}</h4><span className={q.state === "requested" ? "tag tag-attention" : "tag"}>{alumniRequestLabel[q.state]}</span></div>
      <p className="meta">With {q.alum}</p><p className="prose-text">{q.note}</p>
      {q.decision_note && <p className="meta">Note: {q.decision_note}</p>}
      {q.state === "requested" && <ActionForm action={industryAction} context={actor} operation="request-decide" label="Record pairing decision">
        <input type="hidden" name="offer" value={q.offer_id} /><input type="hidden" name="student" value={q.student_id} />
        <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve pairing</option><option value="declined">Decline</option></select></label>
        <label>Note to the student<input name="note" required maxLength={500} /></label></ActionForm>}
    </article></li>)}</ul> : <p className="empty-state">No pairing requests yet.</p>}
  </section>;
}
