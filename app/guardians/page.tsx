import { notFound } from "next/navigation";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { PageHeader } from "../page-header";
import { guardianWorkspace } from "../actions/guardian";
import { requestCategories, type RequestCategory } from "../../lib/connected";
import {
  evidenceLabel, evidenceTypes, guardianPolicy, guardianStudentOptions, MAX_GRANT_DAYS, myGuardianLinks, officeGuardianLinks, recordLabel, recordTypes,
  relationshipLabel, relationships, teacherGuardianInbox, type LinkState,
} from "../../lib/guardian";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";
import { Receipt, VerificationStepper, verificationStep } from "../experience/services-charts";
import { account, scope, workspaces, workspaceQuery } from "../../lib/scope";

const stateLabel: Record<LinkState, string> = {
  waiting_for_guardian: "Waiting for the guardian to sign in and accept", waiting_for_student: "Waiting for the student to confirm",
  waiting_for_check: "Waiting for the office to check identity", active: "Active", paused: "Paused (access is switched off or the student is not current)",
  ended: "Ended",
};
const meetingState: Record<string, string> = { requested: "Waiting for you", accepted: "Accepted", declined: "Declined", cancelled: "Cancelled by the guardian",
  held: "Held", missed: "Missed" };
const categoryLabel: Record<RequestCategory, string> = { enrollment_letter: "Enrollment letter", examinations: "Examinations", fees: "Fees and payments",
  library: "Library", transport: "Transport", other: "Something else" };

export const metadata = { title: "Guardian access" };

export default async function Guardians({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string }> }) {
  const [selection, user] = await Promise.all([searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  if (!["student", "admin", "faculty", "hod"].includes(current.role)) notFound();
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution)?.timezone ?? "Asia/Kolkata";
  const when = (d: Date) => localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(d);
  const day = (d: Date) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: timezone }).format(d);
  const policy = await guardianPolicy(current);
  const header = <PageHeader title="Guardian access" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
    context="Nothing is shared with a guardian unless the college switched this on, the relationship is verified and the student allows it." />;
  const status = <section className="panel stack" aria-labelledby="guardian-switch">
    <h2 id="guardian-switch">{policy.on ? "Guardian access is on" : "Guardian access is off"}</h2>
    <p className="meta">{policy.on ? "This college recorded its approval of a guardian policy." : "The college has not approved a guardian policy, so nothing can be shared."}
      {" "}NEXUS was built against a proposed policy that no college has approved yet.</p>
  </section>;

  if (current.role === "admin") {
    const [links, students] = await Promise.all([officeGuardianLinks(current), guardianStudentOptions(current)]);
    const waiting = links.filter(l => l.state === "waiting_for_check");
    return <Chrome user={user} current={current} section="/guardians">
      {header}
      {status}
      <section className="panel stack" aria-labelledby="policy-decision">
        <h2 id="policy-decision">College decision</h2>
        {policy.history.length > 0 && <ul className="items">{policy.history.map(d => <li key={d.id}>
          {d.state === "approved" ? `Approved by ${d.approved_by} on ${d.approved_on} · version ${d.policy_version} · ${d.policy_reference}` : `Switched off: ${d.reason}`}
          <span className="meta"> · recorded by {d.recorded_by}, {when(d.recorded_at)}</span></li>)}</ul>}
        <ActionForm action={guardianWorkspace} context={current} operation="approve-policy" label="Record approval" confirmationTitle="Switch guardian access on"
          confirmation="Record this only after the college has approved a guardian relationship and consent policy. Students can then invite guardians.">
          <label>Approved by (name and post)<input name="approved-by" required minLength={2} maxLength={160} /></label>
          <label>Date approved<input type="date" name="approved-on" required /></label>
          <label>Policy version<input name="version" required maxLength={60} /></label>
          <label>Where the approved text is kept<input name="reference" required maxLength={300} /></label>
        </ActionForm>
        {policy.on && <ActionForm action={guardianWorkspace} context={current} operation="withdraw-policy" label="Switch off" secondary
          confirmationTitle="Switch guardian access off" confirmation="Every guardian loses access at once. Links and grants are kept but give nothing.">
          <label>Reason<input name="reason" required maxLength={300} /></label>
        </ActionForm>}
      </section>
      <section className="panel stack" aria-labelledby="identity-checks">
        <h2 id="identity-checks">Identity checks</h2>
        <p className="meta">Check the person in person against a document. Record only what you checked and the outcome. Do not upload or copy the document.</p>
        {!waiting.length && <p className="empty-state">No guardian is waiting for a check.</p>}
        {waiting.map(l => <article key={l.id} id={`item-${l.id}`} className="stack" aria-label={`Check ${l.guardian_name} for ${l.student}`}>
          <h3>{l.guardian_name} · {relationshipLabel[l.relationship]} of {l.student}</h3>
          <p className="meta">{l.guardian_email} · {l.initiated_by === "office" ? "Recorded by the office" : "Invited by the student"}</p>
          <ActionForm action={guardianWorkspace} context={current} operation="check-identity" label="Record check">
            <input type="hidden" name="link" value={l.id} />
            <label>Document checked<select name="evidence" required defaultValue=""><option value="" disabled>Choose</option>
              {evidenceTypes.map(e => <option key={e} value={e}>{evidenceLabel[e]}</option>)}</select></label>
            <label>Outcome<select name="outcome" required defaultValue=""><option value="" disabled>Choose</option>
              <option value="verified">Verified</option><option value="not_verified">Not verified (ends the link)</option></select></label>
          </ActionForm>
        </article>)}
      </section>
      {policy.on && <section className="panel stack" aria-labelledby="record-relationship">
        <h2 id="record-relationship">Record a relationship</h2>
        <p className="meta">Use this when the office holds evidence of a relationship. The student must still confirm it, and the guardian must sign in with this email.</p>
        <ActionForm action={guardianWorkspace} context={current} operation="record-relationship" label="Record relationship">
          <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose</option>
            {students.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Guardian email<input type="email" name="email" required maxLength={254} /></label>
          <label>Relationship<select name="relationship" required>{relationships.map(r => <option key={r} value={r}>{relationshipLabel[r]}</option>)}</select></label>
        </ActionForm>
      </section>}
      <section className="panel stack" aria-labelledby="all-links">
        <h2 id="all-links">Guardian links</h2>
        <p className="meta">The office never sees what a student shares.</p>
        {!links.length && <p className="empty-state">No guardian links yet.</p>}
        <ul className="items">{links.map(l => <li key={l.id} className="stack">
          <span><strong>{l.student}</strong> · {l.guardian_name ?? l.guardian_email} · {relationshipLabel[l.relationship]} · {stateLabel[l.state]}
            {l.evidence_type ? ` · checked against ${evidenceLabel[l.evidence_type].toLowerCase()} by ${l.checked_by}` : ""}</span>
          {verificationStep(l.state) !== null && <VerificationStepper current={verificationStep(l.state)!} done={l.state === "active"} />}
          {l.state !== "ended" && <ActionForm action={guardianWorkspace} context={current} operation="end-link" label="End link" secondary
            confirmationTitle="End guardian link" confirmation="The guardian loses all access for this student at once.">
            <input type="hidden" name="link" value={l.id} />
          </ActionForm>}
        </li>)}</ul>
      </section>
    </Chrome>;
  }

  if (current.role === "student") {
    const links = await myGuardianLinks(current);
    const open = links.filter(l => l.state !== "ended");
    return <Chrome user={user} current={current} section="/guardians">
      {header}
      {status}
      {policy.on && open.length < 3 && <section className="panel stack" aria-labelledby="invite">
        <h2 id="invite">Invite a guardian</h2>
        <p className="meta">Your guardian signs in with their own email. The college office then checks who they are. You choose what to share afterwards.</p>
        <ActionForm action={guardianWorkspace} context={current} operation="invite" label="Invite guardian">
          <label>Guardian&apos;s email<input type="email" name="email" required maxLength={254} /></label>
          <label>Relationship<select name="relationship" required>{relationships.map(r => <option key={r} value={r}>{relationshipLabel[r]}</option>)}</select></label>
        </ActionForm>
      </section>}
      {!links.length && <p className="panel">You have no guardian links.</p>}
      {links.some(l => l.state === "active") && <section className="panel stack" aria-labelledby="sharing-now">
        <h2 id="sharing-now">What each guardian can see now</h2>
        <div className="table-scroll" tabIndex={0}><table><caption className="meta">From your active grants</caption>
          <thead><tr><th scope="col">Record</th>{links.filter(l => l.state === "active").map(l => <th key={l.id} scope="col">{l.guardian_name ?? l.guardian_email}</th>)}</tr></thead>
          <tbody>{recordTypes.map(t => <tr key={t}><th scope="row">{recordLabel[t]}</th>
            {links.filter(l => l.state === "active").map(l => { const on = l.grants.some(g => g.live && g.record_types.includes(t));
              return <td key={l.id}>{on ? <span className="tag">Shared</span> : <span className="meta">No</span>}</td>; })}</tr>)}</tbody>
        </table></div>
      </section>}
      {links.map(l => <section key={l.id} id={`item-${l.id}`} className="panel stack" aria-label={`Guardian ${l.guardian_name ?? l.guardian_email}`}>
        <h2>{l.guardian_name ?? l.guardian_email} · {relationshipLabel[l.relationship]}</h2>
        <p className="meta">{l.guardian_email} · {stateLabel[l.state]}</p>
        {verificationStep(l.state) !== null && <VerificationStepper current={verificationStep(l.state)!} done={l.state === "active"} />}
        {l.state === "waiting_for_student" && policy.on && <ActionForm action={guardianWorkspace} context={current} operation="confirm" label="Confirm relationship">
          <input type="hidden" name="link" value={l.id} />
          <p className="meta">The college office recorded this relationship. Confirm only if it is right.</p>
        </ActionForm>}
        {l.state === "active" && <details>
          <summary className="touch">Share something</summary>
          <ActionForm action={guardianWorkspace} context={current} operation="grant" label="Grant access">
            <input type="hidden" name="link" value={l.id} />
            <fieldset className="stack"><legend>What your guardian may see or do</legend>
              {recordTypes.map(t => <label key={t}><input type="checkbox" name="types" value={t} /> {recordLabel[t]}</label>)}</fieldset>
            <fieldset className="stack"><legend>Requests they may start for you (only if you ticked service requests)</legend>
              {requestCategories.map(c => <label key={c}><input type="checkbox" name="categories" value={c} /> {categoryLabel[c]}</label>)}</fieldset>
            <label>Why you are sharing<input name="purpose" required minLength={3} maxLength={300} /></label>
            <label>For how many days (up to {MAX_GRANT_DAYS})<input type="number" name="days" required min={1} max={MAX_GRANT_DAYS} defaultValue={30} /></label>
          </ActionForm>
        </details>}
        {l.grants.length > 0 && <div className="stack">
          <h3>What you shared</h3>
          <ul className="items">{l.grants.map(g => <li key={g.id} className="stack" aria-label={`Grant ${g.purpose}`}>
            <span><strong>{g.record_types.map(t => recordLabel[t]).join(", ")}</strong>{g.request_categories.length ? ` (requests: ${g.request_categories.map(c => categoryLabel[c]).join(", ")})` : ""}</span>
            <span className="meta">{g.purpose} · from {day(g.starts_at)} {g.revoked_at ? `· revoked ${when(g.revoked_at)}` : g.live ? `· until ${day(g.expires_at)}` : `· ended ${day(g.expires_at)}`}
              {g.last_used ? ` · last used ${when(g.last_used)}` : " · not used yet"}</span>
            {g.revoked_at && <Receipt title="Revoke receipt" rows={[
              ["Stopped sharing", `${g.record_types.map(t => recordLabel[t]).join(", ")}${g.request_categories.length ? ` (requests: ${g.request_categories.map(c => categoryLabel[c]).join(", ")})` : ""}`],
              ["With", `${l.guardian_name ?? l.guardian_email}, ${relationshipLabel[l.relationship].toLowerCase()}`],
              ["Revoked", when(g.revoked_at)],
              ["Took effect", "At once. Every guardian page checks the grant again, so nothing under it can be opened now"],
              ["Was shared", `${day(g.starts_at)} to ${day(g.revoked_at)} (planned until ${day(g.expires_at)})`],
              ["Last opened by them", g.last_used ? when(g.last_used) : "Never opened"],
            ]} />}
            {g.live && <ActionForm action={guardianWorkspace} context={current} operation="revoke" label="Revoke" secondary
              confirmationTitle="Revoke access" confirmation="Your guardian stops seeing this at once.">
              <input type="hidden" name="grant" value={g.id} />
            </ActionForm>}
          </li>)}</ul>
        </div>}
        {l.state !== "ended" && <ActionForm action={guardianWorkspace} context={current} operation="end-link" label="End link" secondary
          confirmationTitle="End guardian link" confirmation="Your guardian loses all access at once. You can invite them again later.">
          <input type="hidden" name="link" value={l.id} />
        </ActionForm>}
      </section>)}
    </Chrome>;
  }

  const inbox = await teacherGuardianInbox(current);
  return <Chrome user={user} current={current} section="/guardians">
    {header}
    {status}
    <section className="panel stack" aria-labelledby="guardian-messages">
      <h2 id="guardian-messages">Messages from guardians</h2>
      <p className="meta">You see a conversation only while the student allows it and you teach or mentor them.</p>
      {!inbox.threads.length && <p className="empty-state">No open conversations.</p>}
      {inbox.threads.map(t => <article key={t.link} className="stack" aria-label={`Conversation with ${t.guardian}`}>
        <h3>{t.guardian} · {relationshipLabel[t.relationship]} of {t.student}</h3>
        <ul className="items">{t.messages.map(m => <li key={m.id}><strong>{m.from_guardian ? t.guardian : "You"}</strong> · <span className="meta">{when(m.sent_at)}</span>
          <p className="prose-text">{m.body}</p></li>)}</ul>
        <ActionForm action={guardianWorkspace} context={current} operation="reply" label="Send reply">
          <input type="hidden" name="link" value={t.link} />
          <label>Reply<textarea name="body" required maxLength={2000} /></label>
        </ActionForm>
      </article>)}
    </section>
    <section className="panel stack" aria-labelledby="guardian-meetings">
      <h2 id="guardian-meetings">Meeting requests</h2>
      {!inbox.meetings.length && <p className="empty-state">No meeting requests.</p>}
      {inbox.meetings.map(m => <article key={m.id} id={`item-${m.id}`} className="stack" aria-label={`Meeting with ${m.guardian}`}>
        <h3>{m.guardian} · about {m.student}</h3>
        <p className="meta">{when(m.starts_at)} · {meetingState[m.state] ?? m.state}{m.place ? ` · ${m.place}` : ""}{m.note ? ` · ${m.note}` : ""}</p>
        <p className="prose-text">{m.topic}</p>
        {m.state === "requested" && !m.past && <>
          <ActionForm action={guardianWorkspace} context={current} operation="decide-meeting" label="Accept">
            <input type="hidden" name="meeting" value={m.id} /><input type="hidden" name="decision" value="accept" />
            <label>Place<input name="place" required maxLength={160} /></label>
          </ActionForm>
          <ActionForm action={guardianWorkspace} context={current} operation="decide-meeting" label="Decline" secondary>
            <input type="hidden" name="meeting" value={m.id} /><input type="hidden" name="decision" value="decline" />
            <label>Note to the guardian<input name="note" required maxLength={300} /></label>
          </ActionForm>
        </>}
        {m.state === "accepted" && m.past && <ActionForm action={guardianWorkspace} context={current} operation="record-meeting" label="Record meeting">
          <input type="hidden" name="meeting" value={m.id} />
          <label>Did the guardian attend?<select name="held" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="yes">Yes, held</option><option value="no">No, missed</option></select></label>
        </ActionForm>}
      </article>)}
    </section>
  </Chrome>;
}
