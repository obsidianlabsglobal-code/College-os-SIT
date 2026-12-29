import Link from "next/link";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { DoneNotice } from "../done-notice";
import { Field } from "../field";
import { ActionForm } from "../forms";
import { prefill } from "../../lib/ask/prefill";
import { FilledNote } from "../search/filled-note";
import { caseAction } from "../actions/cases";
import { recordOpened } from "../../lib/record-access";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { caseKind, caseKinds, coordinatorRole, evidenceKinds, caseStaff, cases, caseSummary, integrityPolicy, responsePolicy, studentDepartments, supportStudents, type CaseKind, privateKinds } from "../../lib/cases";
import { assessmentHistory } from "../../lib/assignments";
import { selectedItem } from "../../lib/queue-detail";
import { RepresentativeDesk, Representatives } from "./representatives";
import { localeDateFormat } from "../../lib/locale-format";

// OP-016: plain-language names for the recorded steps on a repair or safety report.
const stepLabel: Record<string, string> = { "case.opened": "Reported", "case.assigned": "Owner assigned", "case.started": "Work started", "case.noted": "Note added",
  "case.closed": "Outcome recorded", "case.reopened": "Reopened", "case.confirmed": "Confirmed fixed", "case.withdrawn": "Taken back by the sender", "case.evidence_report": "Photo added",
  "case.evidence_resolution": "Evidence of the fix added" };
const stateLabel = { open: "Open", in_progress: "In progress", resolved: "Resolved", declined: "Declined" };
const kindLabel: Record<CaseKind, string> = { support: "Student support", grievance: "Grievances", facility: "Repairs", integrity: "Integrity appeals", department: "Department requests", representation: "Student representation", letter: "Letters", transport_incident: "Transport incidents", lost_and_found: "Lost and found", safety: "Safety incidents" };
const about: Record<CaseKind, string> = {
  support: "Academic support coordinated by the department head. Students do not see these cases.",
  grievance: "Confidential complaints to the administrative office. Grievances open for more than 7 days are visible to the principal by title only.",
  facility: "Repairs reported to the office. Whoever reported a repair confirms it is fixed, or reopens it within 14 days if it is not.",
  integrity: "Confidential appeals about an assessment, tied to the published integrity policy version. Reviewed in the course’s department.",
  department: "Requests to a department where you study, routed by its head to an accountable teacher.",
  representation: "Issues raised for students generally. Every current student can read them and add support; the office owns the response.",
  letter: "Leave and permission letters submitted to the office. Only you and the office can read them; draft one from Letter drafts.",
  transport_incident: "Problems on a bus or at a stop, reported to the transport office. Only you and the transport office can read your report.",
  lost_and_found: "Items lost or found on college transport. Only you and the transport office can read your report.",
  safety: "Injuries, hazards and near misses on campus, reported to the office. The principal can read them; reports nobody has taken up within the response window are flagged. In an emergency, call for help first.",
};

export const metadata = { title: "Cases and requests" };

export default async function Cases({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const kinds = caseKinds[current.role];
  const asKind = params.kind ?? (params.item && await caseKind(current, params.item));
  const kind = kinds.find(k => k === asKind) ?? kinds[0];
  const [rows, summary, staff, students, departments, policy, assessments, response] = await Promise.all([cases(current, kind), caseSummary(current, kind),
    caseStaff(current, kind), supportStudents(current), studentDepartments(current), integrityPolicy(current), assessmentHistory(current),
    kind === "safety" ? responsePolicy(current) : null]);
  if (privateKinds.includes(kind)) await recordOpened(current, kind === "support" ? "support" : "case", rows.map(r => r.subject_id));
  const query = workspaceQuery(current);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const coordinator = current.role === coordinatorRole(kind);
  const canOpen = kind === "letter" ? false : kind === "facility" || kind === "safety" || kind === "transport_incident" || kind === "lost_and_found" ? current.role !== "principal" : kind === "support" ? (current.role === "hod" || current.role === "faculty") && students.length > 0
    : current.role === "student" && (kind !== "integrity" || !!policy) && (kind !== "department" || departments.length > 0);
  const base = `/cases?${query}&kind=${kind}`;
  const asked = prefill(kind === "facility" ? params : {}, "case");
  // ID-015: ?item=<id> opens one case beside the list on laptops, and on its own on phones.
  const selected = params.item === undefined ? undefined : selectedItem(rows, params.item);
  const caseArticle = (row: (typeof rows)[number], open = false) =>
        <article aria-label={row.title} className="stack">
          <div className="row spread"><h3>{open ? <Link className="queue-open" href={`${base}&item=${row.id}`}>{row.title}</Link> : row.title}</h3><span className={row.state === "open" ? "tag tag-attention" : "tag"}>{row.withdrawn ? "Taken back" : stateLabel[row.state]}{row.escalated && " · escalated"}{row.reopened > 0 && ` · reopened ×${row.reopened}`}{row.confirmed_at && (kind === "transport_incident" ? " · verified by reporter" : " · confirmed fixed")}</span></div>
          {current.role !== "student" && !row.owner_current && (row.state === "open" || row.state === "in_progress") && <p className="tag tag-attention">The owner is no longer on the staff. Reassign this case.</p>}
          <p className="meta">{current.role !== "student" && row.opened_by !== current.account && row.opener !== row.subject ? `${row.subject} · ` : ""}{current.role !== "student" ? `Opened by ${row.opener} · ` : ""}{row.department && `${row.department} · `}Opened {when.format(row.created_at)}
            {current.role !== "student" && ` · ${row.assignee ? `Owner ${row.assignee}` : "No owner"}`}</p>
          {(row.policy || row.assignment) && <p className="meta">{row.assignment && `Assessment: ${row.assignment}`}{row.policy && ` · Policy: ${row.policy}`}</p>}
          {current.role !== "principal" && <p style={kind === "letter" ? { whiteSpace: "pre-wrap" } : undefined}>{row.body}</p>}
          {row.outcome && !row.withdrawn && <p><strong>Outcome:</strong> {row.outcome}</p>}
          {kind === "letter" && row.opened_by === current.account && row.state === "open" && !row.assigned_to && !row.notes.length && <ActionForm action={caseAction} context={current} operation="take-back" label="Take back" secondary>
            <p className="meta">Nobody at the office has taken this up yet, so you can still take it back.</p><input type="hidden" name="case" value={row.id} /></ActionForm>}
          {(["report", "resolution"] as const).map(stage => {
            const files = row.evidence.filter(e => e.stage === stage);
            return files.length > 0 && <div key={stage} className="stack" role="group" aria-label={stage === "report" ? "Photos from the report" : "Evidence of the fix"}>
              <p className="meta">{stage === "report" ? "Photos from the report" : "Evidence of the fix"}</p>
              <ul className="evidence-list">{files.map((file, n) => {
                const href = `/cases/evidence/${file.id}?${query}`;
                return <li key={file.id}>{file.mime === "application/pdf"
                  ? <a href={href}>Download {file.filename}</a>
                  // eslint-disable-next-line @next/next/no-img-element
                  : <a href={href} target="_blank" rel="noopener"><img src={href} alt={`${stage === "report" ? "Report photo" : "Fix photo"} ${n + 1}: ${file.filename}`} width={160} height={120} loading="lazy" /></a>}</li>;
              })}</ul>
            </div>;
          })}
          {kind === "representation" && <p className="meta">{row.supporters} {row.supporters === 1 ? "student supports" : "students support"} this issue</p>}
          {kind === "representation" && current.role === "student" && !row.supported && (row.state === "open" || row.state === "in_progress") &&
            <ActionForm action={caseAction} context={current} operation="support" label="Add my support" secondary><input type="hidden" name="case" value={row.id} /></ActionForm>}
          {row.notes.length > 0 && <ul className="items">{row.notes.map((n, i) => <li key={i} className="meta">{n.author} · {when.format(new Date(n.created_at))}: {n.body}</li>)}</ul>}
          {coordinator && (row.state === "open" || row.state === "in_progress") && <ActionForm action={caseAction} context={current} operation="assign" label={row.assignee ? "Reassign" : "Assign"} secondary>
            <input type="hidden" name="case" value={row.id} />
            <label>Owner<select name="assignee" required defaultValue={row.assigned_to ?? ""}><option value="" disabled>Choose</option>
              {staff.filter(p => coordinatorRole(kind) !== "hod" || p.department === row.department_id).map(p => <option key={`${p.id}${p.department}`} value={p.id}>{p.name}</option>)}</select></label>
          </ActionForm>}
          {row.assigned_to === current.account && row.state === "open" && <ActionForm action={caseAction} context={current} operation="start" label="Start work" secondary>
            <input type="hidden" name="case" value={row.id} /></ActionForm>}
          {current.role !== "student" && current.role !== "principal" && (row.state === "open" || row.state === "in_progress") && <details><summary>Add a note</summary>
            <ActionForm action={caseAction} context={current} operation="note" label="Save note">
              <input type="hidden" name="case" value={row.id} /><label>Note<textarea name="body" required maxLength={2000} /></label></ActionForm></details>}
          {row.assigned_to === current.account && (row.state === "open" || row.state === "in_progress") && <details><summary>Close this case</summary>
            <ActionForm action={caseAction} context={current} operation="close" label="Record outcome">
              <input type="hidden" name="case" value={row.id} />
              <label>Outcome<select name="outcome" required defaultValue="resolved"><option value="resolved">Resolved</option><option value="declined">Declined</option></select></label>
              <label>Reason<textarea name="reason" required maxLength={1000} /></label>
              {evidenceKinds.includes(kind) && <label>Evidence of the fix (optional photo or PDF, 4 MiB, when resolved)
                <input name="evidence" type="file" accept="image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf" /></label>}
            </ActionForm></details>}
          {(kind === "facility" || (kind === "transport_incident" && row.assigned_to !== current.account)) && row.state === "resolved" && row.opened_by === current.account && !row.confirmed_at &&
            <ActionForm action={caseAction} context={current} operation="confirm" label={kind === "transport_incident" ? "Verify this resolution" : "Confirm it is fixed"}><input type="hidden" name="case" value={row.id} /></ActionForm>}
          {kind === "facility" && row.state === "resolved" && row.opened_by === current.account && !row.confirmed_at && <details><summary>Not fixed? Reopen</summary>
            <ActionForm action={caseAction} context={current} operation="reopen" label="Reopen repair">
              <input type="hidden" name="case" value={row.id} /><label>What is still wrong<textarea name="reason" required maxLength={2000} /></label></ActionForm></details>}
          {row.history.length > 0 && <details><summary>History</summary><ol className="items nx-timeline">{row.history.map((h, n) => <li key={n} className="meta">
            {when.format(new Date(h.at))} · {kind === "transport_incident" && h.action === "case.confirmed" ? "Reporter verified resolution" : stepLabel[h.action] ?? "Updated"}{h.actor ? ` · ${h.actor}` : ""}</li>)}</ol></details>}
        </article>;
  return <Chrome user={user} current={current} section="/cases">
    <PageHeader title="Cases and requests" parent={{ href: `/?${query}`, label: "Today" }} context={about[kind]} />
    <DoneNotice done={params.done} messages={{ "taken-back": "Taken back. The office no longer needs to act on it. It stays in your list." }} />
    <p className="panel row spread"><span>Ragging is never acceptable. You can report it by name or anonymously.</span>
      <Link className="button secondary" href={`/cases/anti-ragging?${query}`}>Anti-ragging help and reports</Link></p>
    {kinds.length > 1 && <nav aria-label="Case type" className="row">{kinds.map(k => <Link key={k} href={`/cases?${query}&kind=${k}`}
      aria-current={k === kind ? "page" : undefined} className={k === kind ? "button" : "button secondary"}>{kindLabel[k]}</Link>)}</nav>}
    {current.role !== "student" && <section className="panel" aria-label="Case measures">
      <dl className="metrics">
        <div><dt>Open</dt><dd>{summary.open}</dd></div><div><dt>Without an owner</dt><dd>{summary.unassigned}</dd></div>
        <div><dt>Closed · 90 days</dt><dd>{summary.closed_90d}</dd></div>
        <div><dt>Median time to close</dt><dd>{summary.median_hours === null ? "—" : `${summary.median_hours} h`}</dd></div>
      </dl>
    </section>}
    {response && <section className="panel stack" aria-labelledby="response-title">
      <h2 id="response-title">Response window</h2>
      <p>A safety report with no owner after <strong>{response.escalate_hours} {response.escalate_hours === 1 ? "hour" : "hours"}</strong> is flagged, and the office and the principal are told.
        {response.approved_by && response.approved_at && ` Approved by ${response.approved_by} on ${when.format(response.approved_at)}.`}</p>
      {response.proposed_hours !== null && <p className="meta">Proposed by {response.proposer}: {response.proposed_hours} hours. Reason: {response.proposed_reason}</p>}
      {current.role === "principal" && response.proposed_hours !== null && <div className="row">
        <ActionForm action={caseAction} context={current} operation="decide-window" label="Approve new window">
          <input type="hidden" name="decision" value="approved" /><input type="hidden" name="revision" value={response.revision} /></ActionForm>
        <ActionForm action={caseAction} context={current} operation="decide-window" label="Keep current window" secondary>
          <input type="hidden" name="decision" value="declined" /><input type="hidden" name="revision" value={response.revision} /></ActionForm>
      </div>}
      {current.role === "admin" && <details><summary>Propose a different window</summary>
        <ActionForm action={caseAction} context={current} operation="propose-window" label="Send to the principal">
          <label>Hours before a report is flagged<input name="hours" type="number" min={1} max={168} required defaultValue={response.escalate_hours} /></label>
          <label>Reason<textarea name="reason" required maxLength={500} /></label>
        </ActionForm></details>}
    </section>}
    {kind === "representation" && current.role === "student" && <RepresentativeDesk current={current} issues={rows} />}
    {kind === "representation" && <Representatives current={current} />}
    {canOpen && <section className="panel stack" aria-labelledby="open-title">
      <h2 id="open-title">{{ support: "Open a support case", grievance: "Raise a grievance", facility: "Report a repair", integrity: "Appeal an integrity decision", department: "Request from a department", representation: "Raise an issue for students", letter: "", transport_incident: "Report a transport incident", lost_and_found: "Report a lost or found item", safety: "Report a safety incident" }[kind]}</h2>
      {kind === "integrity" && policy && <p className="meta">Your appeal will cite {policy.title}, version {policy.version}.</p>}
      <FilledNote show={asked.asked} button="Report repair" />
      <ActionForm key={`${kind}|${asked.title}`} action={caseAction} context={current} operation="open" once label={{ support: "Open case", grievance: "Submit grievance", facility: "Report repair", integrity: "Submit appeal", department: "Send request", representation: "Raise issue", letter: "", transport_incident: "Send report", lost_and_found: "Send report", safety: "Send report" }[kind]}>
        <input type="hidden" name="kind" value={kind} />
        {kind === "support" && <label>Student<select name="subject" required defaultValue=""><option value="" disabled>Choose a student</option>
          {students.map(s => <option key={`${s.id}|${s.department}`} value={`${s.id}|${s.department}`}>{s.name} · {s.department_name}</option>)}</select></label>}
        {kind === "department" && <label>Department<select name="department" required defaultValue=""><option value="" disabled>Choose</option>
          {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
        {kind === "integrity" && <label>Assessment<select name="assignment" required defaultValue=""><option value="" disabled>Choose</option>
          {assessments.map(a => <option key={a.id} value={a.id}>{a.course} · {a.title}</option>)}</select></label>}
        <Field label="Subject" name="title" missing="Give it a short subject." required maxLength={160} defaultValue={asked.title} />
        <Field label="Details" name="body" as="textarea" missing="Say what it is about." required maxLength={4000} />
        {evidenceKinds.includes(kind) && <label>Photos (optional, JPEG or PNG, up to 3, 4 MiB in total)
          <input name="photo" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" multiple /></label>}
      </ActionForm>
    </section>}
    <section className="panel stack" aria-labelledby="cases-title">
      <h2 id="cases-title">{kindLabel[kind]}</h2>
      {selected === undefined ? (rows.length ? <ul className="items">{rows.map(row => <li key={row.id} id={`case-${row.id}`}>{caseArticle(row, true)}</li>)}</ul> : <p className="empty-state">No cases.</p>)
        : <div className="queue-detail">
          <nav className="queue-detail-list stack" aria-label={`All ${kindLabel[kind].toLowerCase()}`}>
            {rows.length ? <ul>{rows.map(row => <li key={row.id}><Link className="queue-detail-link" href={`${base}&item=${row.id}`} aria-current={row.id === selected?.id ? "true" : undefined}>
              <span>{row.title}</span><span className="tag">{row.withdrawn ? "Taken back" : stateLabel[row.state]}</span></Link></li>)}</ul> : <p className="empty-state">No cases.</p>}
          </nav>
          <div className="stack" aria-label="Chosen case" role="region">
            <Link className="queue-detail-back" href={base}>Back to all {kindLabel[kind].toLowerCase()}</Link>
            {selected ? caseArticle(selected) : <p>This case is not available to you, or it is in another list.</p>}
          </div>
        </div>}
    </section>
  </Chrome>;
}
