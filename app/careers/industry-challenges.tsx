import { ActionForm } from "../forms";
import { industryAction } from "../actions/industry";
import { challengeStateLabel, myProposals, officeChallenges, openChallenges, partners, proposalStateLabel, submittedProposals } from "../../lib/industry-challenges";
import { departmentSwitches } from "../../lib/active-departments";
import type { Scope } from "../../lib/scope";

// CR-021: industry challenges on the Careers page — briefs and proposals for students, partners, briefs and decisions for the office.
const teamText = (limit: number) => limit === 1 ? "Individual entries" : `Teams of up to ${limit}`;

export async function StudentChallenges({ actor }: { actor: Scope }) {
  const [briefs, mine] = await Promise.all([openChallenges(actor), myProposals(actor)]);
  return <section className="panel stack" aria-labelledby="challenges-title">
    <h2 id="challenges-title">Industry challenges</h2>
    <p className="meta">Problem briefs from industry partners, published by the office. Only you and your teammates see your proposal until you submit it to the office.</p>
    {briefs.length ? <ul className="items">{briefs.map(b => <li key={b.id}><article aria-label={b.title} className="stack">
      <div className="row spread"><h3>{b.title}</h3><span className="tag">{teamText(b.team_limit)}</span></div>
      <p className="meta">{b.partner} · Closes <time dateTime={b.deadline}>{b.deadline}</time>{b.department ? ` · ${b.department} students` : ""}</p>
      <p className="prose-text">{b.brief}</p>
      {!b.joined && <details><summary>Start a proposal</summary>
        <ActionForm action={industryAction} context={actor} operation="proposal-start" label="Start proposal">
          <input type="hidden" name="challenge" value={b.id} />
          <label>Working title<input name="title" required maxLength={160} /></label>
        </ActionForm></details>}
    </article></li>)}</ul> : <p className="empty-state">No open briefs for you right now.</p>}
    <details><summary>Join a classmate’s proposal</summary>
      <ActionForm action={industryAction} context={actor} operation="proposal-join" label="Join proposal">
        <label>Join code from the proposal lead<input name="code" required minLength={8} maxLength={8} autoComplete="off" /></label>
      </ActionForm></details>
    <h3>My proposals</h3>
    {mine.length ? <ul className="items">{mine.map(p => <li key={p.id}><article aria-label={`Proposal ${p.title}`} className="stack">
      <div className="row spread"><h4>{p.title}</h4><span className={p.state === "draft" ? "tag tag-attention" : "tag"}>{proposalStateLabel[p.state]}</span></div>
      <p className="meta">For {p.challenge} · {p.partner} · Lead {p.lead_name} · Team: {p.members.join(", ")}</p>
      {p.join_code && <p>Join code for teammates: <strong>{p.join_code}</strong> <span className="meta">({p.members.length} of {p.team_limit} places)</span></p>}
      {p.decision_note && <p><strong>Office note:</strong> {p.decision_note}</p>}
      {p.state !== "draft" && p.summary && <p className="prose-text">{p.summary}</p>}
      {p.lead && p.state === "draft" && <>
        <ActionForm action={industryAction} context={actor} operation="proposal-save" label="Save draft" secondary>
          <input type="hidden" name="proposal" value={p.id} />
          <label>Title<input name="title" required maxLength={160} defaultValue={p.title} /></label>
          <label>Proposed solution<textarea name="summary" maxLength={3000} defaultValue={p.summary} /></label></ActionForm>
        <details><summary>Submit to the office</summary>
          <ActionForm action={industryAction} context={actor} operation="proposal-submit" label="Submit proposal">
            <input type="hidden" name="proposal" value={p.id} />
            <label>Final title<input name="title" required maxLength={160} defaultValue={p.title} /></label>
            <label>Final proposed solution<textarea name="summary" required maxLength={3000} defaultValue={p.summary} /></label></ActionForm></details>
      </>}
      {!p.lead && p.state === "draft" && <ActionForm action={industryAction} context={actor} operation="proposal-leave" label="Leave proposal" secondary>
        <input type="hidden" name="proposal" value={p.id} /></ActionForm>}
      {p.lead && ["draft", "submitted", "shortlisted"].includes(p.state) && <ActionForm action={industryAction} context={actor} operation="proposal-withdraw"
        label="Withdraw proposal" secondary confirmation="Withdrawing removes your teammates from this proposal and cannot be undone." confirmationTitle="Withdraw this proposal?"
        confirmationLabel="Withdraw"><input type="hidden" name="proposal" value={p.id} /></ActionForm>}
    </article></li>)}</ul> : <p>You have not started or joined a proposal.</p>}
  </section>;
}

export async function OfficeChallenges({ actor }: { actor: Scope }) {
  const [partnerRows, briefs, queue, departments] = await Promise.all([partners(actor), officeChallenges(actor), submittedProposals(actor), departmentSwitches(actor)]);
  return <section className="panel stack" aria-labelledby="office-challenges-title">
    <h2 id="office-challenges-title">Industry partners and challenges</h2>
    <p className="meta">Partners are records the office keeps, not accounts. A brief reaches students only after you publish it. NEXUS sends nothing to partners.</p>
    <details><summary>Record a partner</summary>
      <ActionForm action={industryAction} context={actor} operation="partner-add" label="Record partner">
        <label>Partner name<input name="name" required maxLength={140} /></label>
        <label>Office note (not shown to students)<input name="note" maxLength={500} /></label>
      </ActionForm></details>
    {partnerRows.length > 0 && <details><summary>Add a problem brief</summary>
      <ActionForm action={industryAction} context={actor} operation="challenge-create" label="Save brief as draft">
        <label>Partner<select name="partner" required defaultValue={partnerRows[0].id}>{partnerRows.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Problem brief<textarea name="brief" required maxLength={3000} /></label>
        <label>Open to<select name="department" defaultValue=""><option value="">All current students</option>
          {departments.map(d => <option key={d.id} value={d.id}>{d.name} students</option>)}</select></label>
        <label>Largest team<input name="teamLimit" type="number" min={1} max={6} defaultValue={3} required /></label>
        <label>Closes on<input name="deadline" type="date" required /></label>
      </ActionForm></details>}
    {briefs.length ? <ul className="items">{briefs.map(b => <li key={b.id}><article aria-label={`Brief ${b.title}`} className="stack">
      <div className="row spread"><h3>{b.title}</h3><span className={b.state === "draft" ? "tag tag-attention" : "tag"}>{challengeStateLabel[b.state]}</span></div>
      <p className="meta">{b.partner} · Closes {b.deadline} · {teamText(b.team_limit)} · {b.department ? `${b.department} students` : "All current students"} · {b.proposals} submitted</p>
      {b.state === "draft" && <ActionForm action={industryAction} context={actor} operation="challenge-publish" label="Publish brief"
        confirmation="Eligible students will see this brief and can send proposals." confirmationTitle="Publish this brief?" confirmationLabel="Publish">
        <input type="hidden" name="challenge" value={b.id} /></ActionForm>}
      {b.state === "published" && <ActionForm action={industryAction} context={actor} operation="challenge-close" label="Close brief" secondary>
        <input type="hidden" name="challenge" value={b.id} /></ActionForm>}
    </article></li>)}</ul> : <p className="empty-state">No problem briefs yet.</p>}
    <h3>Submitted proposals</h3>
    {queue.length ? <ul className="items">{queue.map(p => <li key={p.id} id={`item-${p.id}`}><article aria-label={`Proposal ${p.title}`} className="stack">
      <div className="row spread"><h4>{p.title}</h4><span className={p.state === "submitted" ? "tag tag-attention" : "tag"}>{proposalStateLabel[p.state]}</span></div>
      <p className="meta">For {p.challenge} · {p.partner} · Team: {p.members.join(", ")}</p>
      <p className="prose-text">{p.summary}</p>
      {p.decision_note && <p className="meta">Note: {p.decision_note}</p>}
      {(p.state === "submitted" || p.state === "shortlisted") && <ActionForm action={industryAction} context={actor} operation="proposal-decide" label="Record decision">
        <input type="hidden" name="proposal" value={p.id} />
        <label>Decision<select name="decision" defaultValue={p.state === "submitted" ? "shortlisted" : "selected"}>
          {(p.state === "submitted" ? ["shortlisted", "not_selected"] : ["selected", "not_selected"]).map(d => <option key={d} value={d}>{proposalStateLabel[d]}</option>)}</select></label>
        <label>Note to the team<input name="note" required maxLength={500} /></label></ActionForm>}
    </article></li>)}</ul> : <p className="empty-state">No submitted proposals yet.</p>}
  </section>;
}
