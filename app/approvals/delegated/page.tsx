import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { approvalRuleAction } from "../../actions/approvals";
import { courseAction } from "../../actions/courses";
import { nameCorrectionAction } from "../../actions/onboarding";
import { planningAction } from "../../actions/planning";
import { procurementAction } from "../../actions/procurement";
import { scholarshipAction } from "../../actions/scholarships";
import { approvalKindLabel, approvalRules, delegatedQueue, ruleOptions } from "../../../lib/approval-rules";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { pendingNameCorrections } from "../../../lib/student-records";
import { viewerLocale } from "../../../lib/locale-format";

const decisionLabel: Record<string, string> = { approved: "Approved", rejected: "Rejected", returned: "Returned for changes", awarded: "Awarded",
  declined: "Declined", authorized: "Authorized" };
const lendWords: Record<string, string> = {
  policy: "policy drafts they did not write",
  scholarship: "scholarship applications the office routed, except their own or ones they routed",
  procurement: "purchase requests sent to the principal, except their own or ones they sent",
};

export const metadata = { title: "Delegated approvals" };

// AD-016 (and AD-005's principal decisions): rules an approver lends, decisions a delegate can make under them, and the
// name corrections waiting for the principal.
export default async function DelegatedApprovals({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["principal", "hod", "faculty", "admin"].includes(current.role)) notFound();
  const [rules, options, queue, names] = await Promise.all([approvalRules(current), ruleOptions(current), delegatedQueue(current), pendingNameCorrections(current)]);
  const query = workspaceQuery(current);
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const lent = rules.filter(r => !r.mine), received = rules.filter(r => r.mine);
  const status = (r: typeof rules[number]) => r.active ? `active until ${day.format(r.expires_at)}` : r.revoked_at ? "revoked" : r.expires_at < new Date() ? "expired" : "stopped";
  return <Chrome user={user} current={current} section="/policies">
    <PageHeader title="Delegated approvals" parent={{ href: `/policies?${query}`, label: "Policies and services" }}
      context="An approver can lend one kind of decision to a named person for a set number of days. Every decision made that way records the rule it used." />

    {options && <section className="panel stack" aria-labelledby="lend-title">
      <h2 id="lend-title">{options.kinds.includes("course_plan") ? "Lend course plan decisions" : "Lend decisions"}</h2>
      <p className="meta">{options.kinds.includes("course_plan")
        ? "The person can approve or return submitted course plans in your department for courses they do not teach, until the rule expires or you revoke it."
        : `The person can decide one kind of item for you: ${options.kinds.map(k => lendWords[k]).join("; ")}. It lasts until the rule expires or you revoke it.`}</p>
      <ActionForm action={approvalRuleAction} context={current} operation="rule-grant" label="Lend decisions">
        {options.kinds.length > 1 && <label>Decisions<select name="kind" required defaultValue=""><option value="" disabled>Choose</option>
          {options.kinds.map(k => <option key={k} value={k}>{approvalKindLabel[k]}</option>)}</select></label>}
        <label>Person<select name="delegate" required defaultValue=""><option value="" disabled>Choose</option>
          {options.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        {options.departments.length > 1 && <label>Department<select name="department" required defaultValue=""><option value="" disabled>Choose</option>
          {options.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
        <label>Days until it ends<input type="number" name="days" min={1} max={180} defaultValue={14} required /></label>
        <label>Reason<input name="reason" required maxLength={500} placeholder="e.g. covering while I am on leave" /></label>
      </ActionForm>
      {lent.length > 0 ? <ul className="items">{lent.map(r => <li key={r.id}><article aria-label={`Rule for ${r.delegate}`} className="stack">
        <div className="row spread"><h3>{r.delegate}</h3><span className={r.active ? "tag tag-attention" : "tag"}>{r.active ? "Active" : r.revoked_at ? "Revoked" : "Ended"}</span></div>
        <p className="meta">{approvalKindLabel[r.kind]}{r.department ? ` · ${r.department}` : ""} · lent by {r.granted_by} · {status(r)} · {r.reason}</p>
        {r.decisions.length > 0 ? <ul className="items">{r.decisions.map((d, n) => <li key={n}>{d.subject} · {decisionLabel[d.decision]} · {d.reason} · {day.format(d.decided_at)}</li>)}</ul>
          : <p className="meta">No decisions made under this rule.</p>}
        {r.active && <ActionForm action={approvalRuleAction} context={current} operation="rule-revoke" label="Revoke rule" secondary>
          <input type="hidden" name="rule" value={r.id} /></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No rules lent yet.</p>}
    </section>}

    {(received.length > 0 || current.role === "faculty") && <section className="panel stack" aria-labelledby="received-title">
      <h2 id="received-title">Decisions lent to you</h2>
      {received.length ? <ul className="items">{received.map(r => <li key={r.id}>{approvalKindLabel[r.kind]}{r.department ? ` · ${r.department}` : ""} · from {r.granted_by} · {status(r)}
        {r.decisions.length > 0 && ` · ${r.decisions.length} ${r.decisions.length === 1 ? "decision" : "decisions"} made`}</li>)}</ul> : <p className="empty-state">No one has lent you decisions.</p>}
    </section>}

    {queue.length > 0 && <section className="panel stack" aria-labelledby="queue-title">
      <h2 id="queue-title">Waiting for your decision</h2>
      <ul className="items">{queue.map(q => <li key={`${q.kind}:${q.subject}:${q.revision}`}><article aria-label={q.title} className="stack">
        <h3>{q.title}{q.kind === "policy" ? ` · version ${q.revision}` : ""}</h3>
        <p className="meta">{{ policy: `Policy drafted by ${q.by}`, course_plan: `Course plan${q.by ? ` sent by ${q.by}` : ""}`,
          scholarship: `Scholarship application${q.by ? ` routed by ${q.by}` : ""}`, procurement: `Purchase request from ${q.by}` }[q.kind]}</p>
        <p style={{ whiteSpace: "pre-wrap" }}>{q.detail || "No topics listed."}</p>
        {q.kind === "scholarship" ? <ActionForm action={scholarshipAction} context={current} operation="decide" label="Record scholarship decision">
          <input type="hidden" name="application" value={q.subject} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="awarded">Award</option><option value="declined">Decline</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm> : q.kind === "procurement" ? <ActionForm action={procurementAction} context={current} operation="decide" label="Record purchase decision">
          <input type="hidden" name="request" value={q.subject} />
          <label>Decision<select name="choice" required defaultValue=""><option value="" disabled>Choose</option>
            {q.choices.map(c => <option key={c.id} value={c.id}>Authorize {c.label}</option>)}
            <option value="decline">Decline the request</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm> : q.kind === "policy" ? <ActionForm action={planningAction} context={current} operation="policy-decide" label="Record policy decision">
          <input type="hidden" name="policy" value={q.subject} /><input type="hidden" name="version" value={q.revision} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="approve">Approve and publish</option><option value="reject">Reject</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm> : <ActionForm action={courseAction} context={current} operation="plan-decide" label="Record plan decision">
          <input type="hidden" name="offering" value={q.subject} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="approve">Approve</option><option value="return">Return for changes</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label>
        </ActionForm>}
      </article></li>)}</ul>
    </section>}

    {current.role === "principal" && <section className="panel stack" aria-labelledby="names-title">
      <h2 id="names-title">Name corrections waiting for a decision</h2>
      {names.length ? <ul className="items">{names.map(n => <li key={n.id} id={`item-${n.id}`}><article aria-label={`Name correction for ${n.student}`} className="stack">
        <p><strong>{n.old_name}</strong> → <strong>{n.new_name}</strong></p>
        <p className="meta">{n.reason} · asked by {n.requested_by}</p>
        <ActionForm action={nameCorrectionAction} context={current} operation="name-decide" label="Record name decision">
          <input type="hidden" name="correction" value={n.id} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option><option value="approve">Approve</option><option value="reject">Reject</option></select></label>
          <label>Reason<input name="reason" required maxLength={300} /></label>
        </ActionForm>
      </article></li>)}</ul> : <p className="empty-state">No name corrections are waiting.</p>}
    </section>}
  </Chrome>;
}
