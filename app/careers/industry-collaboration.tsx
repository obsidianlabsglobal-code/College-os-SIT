import { ActionForm } from "../forms";
import { industryAction } from "../actions/industry";
import { partners } from "../../lib/industry-challenges";
import { collaborationStateLabel, collaborations, kindLabel, myCollaborations, participantStateLabel, shareableKinds, type Share } from "../../lib/industry-collaboration";
import type { Scope } from "../../lib/scope";

// CR-027: industry collaborations on the Careers page — the office proposes, the principal approves, students consent,
// and every disclosure is checked and logged.
const protectedNote = "Marks, attendance, fees, health and personal details are never shared.";

function ShareLog({ shares, label }: { shares: Share[]; label: string }) {
  if (!shares.length) return <p className="meta">Nothing has been shared yet.</p>;
  return <>
    <ul className="items only-phone" aria-label={label}>{shares.map(s => <li key={s.id} className="stack">
      <strong>{kindLabel[s.kind]}{s.about ? `: ${s.about}` : ""}</strong>
      <span>{s.summary}</span><span className="meta">Shared by {s.shared_by} on {s.shared_at}</span></li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={label}><thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">About</th>
      <th scope="col">Description</th><th scope="col">Shared by</th></tr></thead>
      <tbody>{shares.map(s => <tr key={s.id}><td>{s.shared_at}</td><td>{kindLabel[s.kind]}</td><td>{s.about ?? "—"}</td><td>{s.summary}</td><td>{s.shared_by}</td></tr>)}</tbody>
    </table></div>
  </>;
}

export async function StudentCollaborations({ actor }: { actor: Scope }) {
  const rows = await myCollaborations(actor);
  if (!rows.length) return null;
  return <section className="panel stack" aria-labelledby="my-collab-title">
    <h2 id="my-collab-title">Industry collaborations</h2>
    <p className="meta">You take part only if you agree, and you can withdraw at any time. {protectedNote}</p>
    <ul className="items">{rows.map(c => <li key={c.id} id={`item-${c.id}`}><article aria-label={c.title} className="stack">
      <div className="row spread"><h3>{c.title}</h3><span className={c.my_state === "invited" ? "tag tag-attention" : "tag"}>{participantStateLabel[c.my_state]}</span></div>
      <p className="meta">{c.partner} · Until {c.ends_on} · {collaborationStateLabel[c.state]}</p>
      <p className="prose-text">{c.scope}</p>
      <p className="meta">May be shared: {c.kinds.map(k => kindLabel[k]).join("; ")}</p>
      {c.my_state === "invited" && c.state === "approved" && <div className="row">
        <ActionForm action={industryAction} context={actor} operation="participant-respond" label="Agree to take part">
          <input type="hidden" name="collaboration" value={c.id} /><input type="hidden" name="consent" value="yes" /></ActionForm>
        <ActionForm action={industryAction} context={actor} operation="participant-respond" label="Decline" secondary>
          <input type="hidden" name="collaboration" value={c.id} /><input type="hidden" name="consent" value="no" /></ActionForm></div>}
      {c.my_state === "consented" && <ActionForm action={industryAction} context={actor} operation="participant-withdraw" label="Withdraw my consent" secondary
        confirmation="The office can no longer share anything about you in this collaboration. What was already shared stays in the log." confirmationTitle="Withdraw consent?"
        confirmationLabel="Withdraw"><input type="hidden" name="collaboration" value={c.id} /></ActionForm>}
      <h4>Shared about you</h4><ShareLog shares={c.shares} label={`Shared about you in ${c.title}`} />
    </article></li>)}</ul>
  </section>;
}

export async function OfficeCollaborations({ actor }: { actor: Scope }) {
  const [rows, partnerRows] = await Promise.all([collaborations(actor), partners(actor)]);
  const office = actor.role === "admin";
  return <section className="panel stack" aria-labelledby="collab-title">
    <h2 id="collab-title">Industry collaborations</h2>
    <p className="meta">{office ? "Propose a collaboration for the principal to approve. " : "Approve or decline collaborations the office proposed. "}
      Students join only with consent. {protectedNote} NEXUS sends nothing to the partner; the log records what the office shared.</p>
    {office && partnerRows.length > 0 && <details><summary>Propose a collaboration</summary>
      <ActionForm action={industryAction} context={actor} operation="collab-propose" label="Send to the principal">
        <label>Partner<select name="partner" required defaultValue={partnerRows[0].id}>{partnerRows.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Scope<textarea name="scope" required maxLength={2000} /></label>
        <fieldset><legend>What may be shared</legend>
          {shareableKinds.map(k => <label key={k} className="row"><input type="checkbox" name="kinds" value={k} /> {kindLabel[k]}</label>)}
          <p className="meta">{protectedNote}</p></fieldset>
        <label>Ends on<input name="endsOn" type="date" required /></label>
      </ActionForm></details>}
    {rows.length ? <ul className="items">{rows.map(c => {
      const consented = c.participants.filter(p => p.state === "consented");
      const live = c.state === "approved" && c.current;
      return <li key={c.id} id={`item-${c.id}`}><article aria-label={`Collaboration ${c.title}`} className="stack">
        <div className="row spread"><h3>{c.title}</h3><span className={c.state === "proposed" ? "tag tag-attention" : "tag"}>{collaborationStateLabel[c.state]}</span></div>
        <p className="meta">{c.partner} · Until {c.ends_on}{c.decision_note ? ` · Principal’s note: ${c.decision_note}` : ""}</p>
        <p className="prose-text">{c.scope}</p>
        <p className="meta">May be shared: {c.kinds.map(k => kindLabel[k]).join("; ")}</p>
        {!office && c.state === "proposed" && <ActionForm action={industryAction} context={actor} operation="collab-decide" label="Record decision">
          <input type="hidden" name="collaboration" value={c.id} />
          <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="declined">Decline</option></select></label>
          <label>Note<input name="note" required maxLength={500} /></label></ActionForm>}
        <h4>Participants</h4>
        {c.participants.length ? <ul className="items" aria-label={`Participants in ${c.title}`}>{c.participants.map(p => <li key={p.student_id} className="row spread">
          <span>{p.name}</span><span className="tag">{participantStateLabel[p.state]}</span></li>)}</ul> : <p className="meta">No students invited.</p>}
        {office && live && <details><summary>Invite a student</summary>
          <ActionForm action={industryAction} context={actor} operation="participant-invite" label="Record invitation">
            <input type="hidden" name="collaboration" value={c.id} />
            <label>Student’s college email<input name="email" type="email" required maxLength={254} /></label></ActionForm></details>}
        {office && live && <details><summary>Record a disclosure</summary>
          <ActionForm action={industryAction} context={actor} operation="share" label="Check and record">
            <input type="hidden" name="collaboration" value={c.id} />
            <label>What you shared<select name="kind" required defaultValue={c.kinds[0]}>{c.kinds.map(k => <option key={k} value={k}>{kindLabel[k]}</option>)}</select></label>
            {c.kinds.includes("participant_profile") && <label>About which participant<select name="student" defaultValue="">
              <option value="">Not about one participant</option>{consented.map(p => <option key={p.student_id} value={p.student_id}>{p.name}</option>)}</select></label>}
            {c.kinds.includes("challenge_proposal") && <label>Which selected proposal<select name="proposal" defaultValue="">
              <option value="">Not a proposal</option>{c.selected.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>}
            <label>Describe exactly what you shared<textarea name="summary" required maxLength={1000} /></label>
          </ActionForm></details>}
        {office && c.state === "approved" && <ActionForm action={industryAction} context={actor} operation="collab-close" label="Close collaboration" secondary>
          <input type="hidden" name="collaboration" value={c.id} /></ActionForm>}
        <h4>Disclosure log</h4><ShareLog shares={c.shares} label={`Disclosure log for ${c.title}`} />
      </article></li>;
    })}</ul> : <p className="empty-state">No collaborations yet.</p>}
  </section>;
}
