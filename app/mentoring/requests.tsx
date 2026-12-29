import { mentorDiscovery } from "../../lib/mentor-discovery";
import { mentorOptions } from "../../lib/mentoring";
import { mentorshipRequests } from "../../lib/mentorship-requests";
import type { Scope } from "../../lib/scope";
import { studentLifeAction } from "../actions/student-life";
import { ActionForm } from "../forms";
import { viewerLocale } from "../../lib/locale-format";

const stateLabel: Record<string, string> = { pending: "Waiting for a decision", approved: "Approved", declined: "Declined", withdrawn: "Withdrawn" };

// SL-014: students ask for a mentor; the office or the named mentor decides.
export async function MentorshipRequests({ current }: { current: Scope }) {
  const [requests, listings, options] = await Promise.all([mentorshipRequests(current),
    current.role === "student" ? mentorDiscovery(current, 1) : null, mentorOptions(current)]);
  const open = requests.some(r => r.state === "pending");
  if (current.role === "faculty" && !requests.length) return null;
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  return <section className="panel stack" aria-labelledby="mentorship-requests">
    <h2 id="mentorship-requests">{current.role === "student" ? "Ask for a mentor" : "Mentor requests"}</h2>
    {current.role === "student" && !open && <ActionForm action={studentLifeAction} context={current} operation="mentorship-request" label="Send mentor request">
      {/* shortcut: offers the first 12 published mentors; page through mentorDiscovery if a college lists more. */}
      <label>Preferred mentor (optional)<select name="mentor" defaultValue=""><option value="">Let the office choose</option>
        {listings?.listings.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label>Why you would like a mentor<textarea name="reason" required maxLength={500} /></label>
    </ActionForm>}
    {requests.length ? <ul className="items">{requests.map(r => <li key={r.id} id={`item-${r.id}`}><article aria-label={`Mentor request from ${r.student}`} className="stack">
      <div className="row spread"><strong>{current.role === "student" ? (r.mentor ? `Mentor: ${r.mentor}` : "Mentor chosen by the office") : r.student}</strong>
        <span className={r.state === "pending" ? "tag tag-attention" : "tag"}>{stateLabel[r.state]}</span></div>
      <p className="prose-text">{r.reason}</p>
      <p className="meta">Sent {when.format(r.created_at)}{current.role !== "student" && ` · ${r.mentor ? `asked for ${r.mentor}` : "no mentor named"}`}
        {r.decided_by && ` · decided by ${r.decided_by}: ${r.decision_note}`}</p>
      {current.role === "student" && r.state === "pending" && <ActionForm action={studentLifeAction} context={current} operation="mentorship-withdraw" label="Withdraw request" secondary>
        <input type="hidden" name="request" value={r.id} /></ActionForm>}
      {r.decidable && <ActionForm action={studentLifeAction} context={current} operation="mentorship-decide" label="Record decision">
        <input type="hidden" name="request" value={r.id} />
        <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
          <option value="approve">Approve and start mentoring</option><option value="decline">Decline</option></select></label>
        {options && <label>Mentor to assign<select name="mentor" defaultValue={r.mentor_id ?? ""}><option value="">The mentor the student named</option>
          {options.faculty.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        <label>Note to the student<input name="note" required maxLength={300} /></label>
      </ActionForm>}
    </article></li>)}</ul> : <p>{current.role === "student" ? "You have not asked for a mentor yet." : "No mentor requests yet."}</p>}
  </section>;
}
