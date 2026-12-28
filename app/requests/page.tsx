import { Framed, PageFrame } from "../skeleton";
import { PageHeader } from "../page-header";
import { PartMissing } from "../part";
import { orMissing } from "../../lib/part-failure";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import Link from "next/link";
import { CLOSED_REQUESTS_SHOWN, desks, requestCategories, requestPage, requestStaff, serviceDesks, type Desk, type QueueView, type RequestCategory } from "../../lib/connected";
import { Chrome } from "../chrome";
import { DoneNotice } from "../done-notice";
import { Field } from "../field";
import { ActionForm } from "../forms";
import { prefill } from "../../lib/ask/prefill";
import { FilledNote } from "../search/filled-note";
import { RecordHistory } from "../record-history";
import { recordHistories } from "../../lib/record-history";
import { connected } from "../actions/connected";
import { planningAction } from "../actions/planning";
import { selectedItem } from "../../lib/queue-detail";
import { RequestFlow } from "../experience/design-charts";
import { GuidedStep, ReviewClock, StateGraph, type GraphState } from "../experience/services-charts";
import { REVIEW_TARGET_HOURS, reviewTargetActive } from "../../lib/service-timelines";

// Rows 162 and 312: every state a request can be in and the moves lib/connected.ts allows between them (advanceRequest).
const requestStates: GraphState[][] = [[{ key: "submitted", label: "Submitted" }], [{ key: "in_progress", label: "In progress" }],
  [{ key: "resolved", label: "Resolved", tone: "done" }, { key: "declined", label: "Declined", tone: "stop" }]];

const statuses: Record<string,string> = { submitted: "Submitted", in_progress: "In progress", resolved: "Resolved", declined: "Declined" };

const views: Record<QueueView,string> = { desk: "My desks", mine: "Assigned to me", unassigned: "Unassigned", all: "All requests" };
// OP-012: plain names for request kinds and desks.
const categoryLabel: Record<RequestCategory,string> = { enrollment_letter: "Enrollment letter", examinations: "Examinations", fees: "Fees and payments",
  library: "Library", transport: "Transport", other: "Something else" };
const deskLabel: Record<Desk,string> = { general: "General office", examinations: "Examinations desk", accounts: "Accounts desk", library: "Library desk", transport: "Transport desk" };

export const metadata = { title: "Service requests" };

export default async function Requests({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [selection,user] = await Promise.all([searchParams,account()]);
  const current = await scope(selection.institution,selection.role);
  if (current.role !== "admin" && current.role !== "student") notFound();
  return <Chrome user={user} current={current} section="/requests">
    <PageHeader title="Service requests" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }} />
    <DoneNotice done={selection.done} messages={{ "taken-back": "Taken back. The office no longer needs to act on it. It stays in your list." }} />
    <Framed fallback={<PageFrame label="Loading requests" shape={current.role === "student" ? "columns" : "list"} />}><Shown selection={selection} current={current} /></Framed>
  </Chrome>;
}

async function Shown({ selection, current }: { selection: Record<string, string | undefined>; current: Scope }) {
  const view: QueueView = selection.view === "mine" || selection.view === "unassigned" || selection.view === "desk" ? selection.view : "all";
  // PR-026: every open request and the newest closed ones; "Show older" adds more closed ones each time.
  const show = Math.min(3000, Math.max(CLOSED_REQUESTS_SHOWN, Math.trunc(Number(selection.show)) || CLOSED_REQUESTS_SHOWN));
  const [{ records, older, counts }, staff, board] = await Promise.all([requestPage(current, view, show, selection.item), requestStaff(current), serviceDesks(current)]);
  const missing: string[] = [];
  const [steps, reviewMark] = await Promise.all([orMissing<Awaited<ReturnType<typeof recordHistories>>>("requests.steps", recordHistories(current, "service_request", records.map(r => r.id)), new Map(), missing, "the steps of each request"), reviewTargetActive(current)]);  // OP-016
  const now = new Date(), certificate = prefill(selection, "certificate"), general = prefill(selection, "request"), asked = certificate.asked || general.asked;
  const stepAt = (id: string, action: string) => steps.get(id)?.find(step => step.action === action)?.at ?? null;
  const eligible = (desk: Desk) => staff.filter(person => desk === "general" || person.desks.includes(desk));
  const query = workspaceQuery(current);
  const list = `/requests?${query}${current.role === "admin" ? `&view=${view}` : ""}`;
  const base = show > CLOSED_REQUESTS_SHOWN ? `${list}&show=${show}` : list;
  // ID-015: ?item=<id> opens one request beside the list on laptops, and on its own on phones.
  const selected = selection.item === undefined ? undefined : selectedItem(records, selection.item);
  const requestArticle = (record: (typeof records)[number], open = false) => <article key={record.id} className="stack" aria-label={`${categoryLabel[record.category]}, reference ${record.id}`}>
          <div><h3>{open ? <Link className="queue-open" href={`${base}&item=${record.id}`}>{categoryLabel[record.category]}{current.role === "admin" ? ` · ${record.student}` : ""}</Link> : <>{categoryLabel[record.category]}{current.role === "admin" ? ` · ${record.student}` : ""}</>}</h3><p className="meta">Reference <span title={record.id}>{record.id.slice(0, 8).toUpperCase()}</span></p>
            <p className="row" style={{ gap: ".375rem", marginBlock: ".5rem" }}><span className="tag">{record.withdrawn ? "Taken back" : statuses[record.status]}</span> <span className={record.my_desk ? "tag tag-attention" : "tag"}>{deskLabel[record.desk]}{record.my_desk ? " · your desk" : ""}</span></p>
            {!record.withdrawn && <StateGraph title="Where this request can go next" columns={requestStates} current={record.status} />}
            {current.role === "admin" && !record.withdrawn && <ReviewClock submitted={new Date(record.created_at)} now={now} reviewing={record.status === "in_progress"} targetHours={reviewMark ? REVIEW_TARGET_HOURS : null}
              started={(s => s && new Date(s))(stepAt(record.id, "service_request.in_progress"))}
              closed={record.status === "resolved" || record.status === "declined" ? (s => s && new Date(s))(stepAt(record.id, `service_request.${record.status}`)) : null} />}</div>
          <p className="prose-text">{record.description}</p>
          {record.by_guardian && <p className="meta">Raised by a guardian on the student&apos;s behalf</p>}
          {current.role === "admin" && <p className="meta">{record.assignee ? `Assigned to ${record.assignee}` : "Unassigned"}</p>}
          {record.handler && <p className="meta">Handled by {record.handler}</p>}
          {current.role === "admin" && (record.status === "submitted" || record.status === "in_progress") && eligible(record.desk).length > 0 &&
            <ActionForm action={connected} context={current} operation="assign-request" label={record.assigned_to ? "Reassign" : "Assign"} secondary>
              <input name="id" type="hidden" value={record.id} />
              <label>Owner<select name="assignee" defaultValue={eligible(record.desk).some(p => p.id === (record.assigned_to ?? current.account)) ? record.assigned_to ?? current.account : undefined}>
                {eligible(record.desk).map(person => <option key={person.id} value={person.id}>{person.id === current.account ? `${person.name} (you)` : person.name}</option>)}</select></label>
            </ActionForm>}
          {current.role === "admin" && (record.status === "submitted" || record.status === "in_progress") && <details><summary className="touch">Send to another desk</summary>
            <ActionForm action={connected} context={current} operation="reroute-request" label="Move to desk" secondary>
              <input name="id" type="hidden" value={record.id} />
              <label>Desk<select name="desk" required defaultValue="">{<option value="" disabled>Choose</option>}
                {desks.filter(d => d !== record.desk).map(d => <option key={d} value={d}>{deskLabel[d]}</option>)}</select></label>
            </ActionForm></details>}
          {record.outcome && !record.withdrawn && <p className="prose-text">{record.outcome}</p>}
          {current.role === "student" && record.status === "submitted" && !record.assigned_to && !record.by_guardian && !record.certificate_id && <ActionForm action={connected} context={current} operation="take-back-request" label="Take back" secondary>
            <p className="meta">Nobody at the office has taken this up yet, so you can still take it back.</p><input name="id" type="hidden" value={record.id} />
          </ActionForm>}
          {current.role === "admin" && record.category === "enrollment_letter" && !record.certificate_id && (record.status === "submitted" || record.status === "in_progress")
            && (record.assigned_to ? record.assigned_to === current.account : record.can_act) && <ActionForm action={planningAction} context={current} operation="certificate-from-request" label="Prepare certificate from this request" secondary>
            <p className="meta">Fills in a bonafide (enrollment) certificate for {record.student} from current records. You check it and issue it under Certificates; issuing marks this request resolved and tells the student.</p>
            <input name="request" type="hidden" value={record.id} />
          </ActionForm>}
          {record.certificate_id && (current.role === "admin"
            ? <p><Link href={`/certificates?${query}#certificate-${record.certificate_id}`}>{record.certificate_state === "draft" ? "Certificate draft ready to check and issue" : record.certificate_state === "issued" ? "Certificate issued from this request" : "Certificate from this request was revoked"}</Link></p>
            : <p><Link className="button" href={`/certificates/${record.certificate_id}?${query}`}>{record.certificate_state === "revoked" ? "See your withdrawn certificate" : "Open your certificate to view or print"}</Link></p>)}
          {current.role === "admin" && record.status === "submitted" && (record.assigned_to ? record.assigned_to === current.account : record.can_act) && <ActionForm action={connected} context={current} operation="advance-request" label="Start review">
            <input name="id" type="hidden" value={record.id} /><input name="status" type="hidden" value="in_progress" />
          </ActionForm>}
          {current.role === "admin" && record.status === "in_progress" && (!record.assigned_to || record.assigned_to === current.account) && <ActionForm action={connected} context={current} operation="advance-request" label="Record outcome">
            <input name="id" type="hidden" value={record.id} />
            <label>Decision<select name="status"><option value="resolved">Resolve</option><option value="declined">Decline</option></select></label>
            <label>Outcome<textarea name="outcome" maxLength={4000} required /></label>
          </ActionForm>}
          <RecordHistory steps={steps.get(record.id)} />
        </article>;
  return <>
    <PartMissing what={missing} />
    {current.role === "admin" && view === "all" && records.length > 0 && <section className="panel" aria-label="Where requests stand">
      <RequestFlow title="Where every request stands now" counts={counts} /></section>}
    <div className={current.role === "student" ? "grid" : "stack"}>
      <section className="panel stack">
        <h2>{current.role === "admin" ? "Student requests" : "Your requests"}</h2>
        {current.role === "admin" && <nav className="row" data-view-tabs aria-label="Which ones to show">{(Object.keys(views) as QueueView[]).map(key =>
          <Link key={key} href={`/requests?${query}&view=${key}`} aria-current={key === view ? "page" : undefined}
            className={key === view ? "button" : "button secondary"}>{views[key]}</Link>)}</nav>}
        {!records.length && <p className="empty-state">{view === "mine" ? "No requests are assigned to you." : view === "unassigned" ? "Every open request has an owner."
          : view === "desk" ? "Nothing is waiting on your desks." : "No requests yet."}</p>}
        {selected === undefined ? records.map(record => requestArticle(record, true)) : <div className="queue-detail">
          <nav className="queue-detail-list stack" aria-label="All requests in this view">
            <ul>{records.map(record => <li key={record.id}><Link className="queue-detail-link" href={`${base}&item=${record.id}`} aria-current={record.id === selected?.id ? "true" : undefined}>
              <span>{current.role === "admin" ? record.student : categoryLabel[record.category]}</span><span className="tag">{record.withdrawn ? "Taken back" : statuses[record.status]}</span></Link></li>)}</ul>
          </nav>
          <div className="stack" aria-label="Chosen request" role="region">
            <Link className="queue-detail-back" href={base}>Back to all requests</Link>
            {selected ? requestArticle(selected) : <p>This request is not available to you, or it is in another view.</p>}
          </div>
        </div>}
        {older && <p><Link className="button secondary" scroll={false} href={`${list}&show=${show + CLOSED_REQUESTS_SHOWN}${selection.item ? `&item=${encodeURIComponent(selection.item)}` : ""}`}>Show older requests</Link></p>}
      </section>
      {current.role === "student" && <section className="panel">
        <h2 id="ask-title">Make a request</h2>
        <p className="meta">Your request goes to the desk that handles it, or to the general office.</p>
        <FilledNote show={asked} button="Submit request" />
        <ActionForm key={`${certificate.purpose}|${asked}|${general.title}`} action={connected} context={current} operation="create-request" label="Submit request" once draft={asked ? false : undefined}>
          <GuidedStep step={1} of={3} title="Choose what you need">
            <Field label="Kind of request" name="category" as="select" defaultValue={general.asked ? general.title === "fees" ? "fees" : "other" : "enrollment_letter"}>{requestCategories.map(c => <option key={c} value={c}>{categoryLabel[c]}</option>)}</Field>
          </GuidedStep>
          <GuidedStep step={2} of={3} title="Say why and how you want it">
            <Field label="Purpose and delivery needs" name="description" as="textarea" missing="Say what you need and why." maxLength={4000} required defaultValue={certificate.asked ? `Bonafide certificate${certificate.purpose ? ` for ${certificate.purpose[0].toLowerCase()}${certificate.purpose.slice(1)}` : ""}.` : undefined} />
          </GuidedStep>
          <GuidedStep step={3} of={3} title="Check and send">
            <p className="meta">Read it once more. After you submit, it appears under Your requests with where it stands.</p>
          </GuidedStep>
        </ActionForm>
      </section>}
      {board && <section className="panel stack" aria-labelledby="desks-title">
        <h2 id="desks-title">Service desks</h2>
        <p className="meta">Each kind of request goes to its desk while someone is on it; everything else goes to the general office, which is the whole office staff.</p>
        <div className="table-scroll"><table aria-label="Request routing"><thead><tr><th scope="col">Kind of request</th><th scope="col">Handled by</th></tr></thead>
          <tbody>{board.routes.map(r => <tr key={r.category}><th scope="row">{categoryLabel[r.category]}</th><td>{deskLabel[r.desk]}</td></tr>)}</tbody></table></div>
        <details><summary className="touch">Change who handles a kind of request</summary>
          <ActionForm action={connected} context={current} operation="desk-route" label="Save routing">
            <label>Kind of request<select name="category" required defaultValue="">{<option value="" disabled>Choose</option>}
              {requestCategories.map(c => <option key={c} value={c}>{categoryLabel[c]}</option>)}</select></label>
            <label>Desk<select name="desk" required defaultValue="">{<option value="" disabled>Choose</option>}
              {desks.map(d => <option key={d} value={d}>{deskLabel[d]}</option>)}</select></label>
          </ActionForm></details>
        <ul className="items">{board.desks.map(d => <li key={d.desk}><div className="stack" role="group" aria-label={deskLabel[d.desk]}>
          <strong>{deskLabel[d.desk]}</strong>
          {d.members.length ? <ul className="items">{d.members.map(m => <li key={m.id} className="row spread"><span>{m.name}</span>
            <ActionForm action={connected} context={current} operation="desk-remove" label={`Take ${m.name} off`} secondary><input type="hidden" name="id" value={m.id} /></ActionForm></li>)}</ul>
            : <p className="meta">Nobody yet. Requests for this desk go to the general office.</p>}
        </div></li>)}</ul>
        <details><summary className="touch">Put someone on a desk</summary>
          <ActionForm action={connected} context={current} operation="desk-add" label="Add to desk">
            <label>Desk<select name="desk" required defaultValue="">{<option value="" disabled>Choose</option>}
              {desks.filter(d => d !== "general").map(d => <option key={d} value={d}>{deskLabel[d]}</option>)}</select></label>
            <label>Office staff member<select name="account" required defaultValue="">{<option value="" disabled>Choose</option>}
              {staff.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          </ActionForm></details>
      </section>}
    </div>
  </>;
}
