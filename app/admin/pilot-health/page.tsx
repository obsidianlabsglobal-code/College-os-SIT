import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome, roleLabels } from "../../chrome";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { pilotHealth } from "../../../lib/pilot-health";
import { lastRetention, retentionPeriods } from "../../../lib/retention";
import { ActionForm } from "../../forms";
import { planningAction } from "../../actions/planning";
import { localeDateFormat } from "../../../lib/locale-format";
import { channelOverview } from "../../../lib/channel-delivery";
import { aiStatus } from "../../../lib/providers/ai";
import { geminiCallSummary } from "../../../lib/providers/gemini-calls";
import { AiModelStatus } from "../../aura/ai-model-status";

export const metadata = { title: "Setup progress" };

export default async function PilotHealth({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [health, retention, periods, channels] = await Promise.all([pilotHealth(current), lastRetention(current), retentionPeriods(current), channelOverview(current)]);
  if (!health) notFound();
  const model = aiStatus(current.institution);
  const modelCalls = model.provider === "gemini" ? await geminiCallSummary(current.institution) : null;
  const query = workspaceQuery(current);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const waiting = health.pending.reduce((n, p) => n + p.waiting, 0);
  const steps: [keyof typeof health.setup, string, string][] = [
    ["college", "Set the academic year and campuses", "/admin?view=college"], ["departments", "Switch on the first departments", "/admin?view=joining"],
    ["privacy", "Require the approved privacy notice", "/admin?view=joining"], ["teachers", "Import the teachers", "/admin/roster-import"],
    ["courses", "Give every course a teacher", "/subjects"], ["students", "Share the join link so students join", "/admin?view=joining"],
    ["timetable", "Publish the timetable", "/timetable"], ["attendance", "Get the attendance policy approved", "/policies"]];
  return <Chrome user={user} current={current} section="/admin">
    <PageHeader title="Setup progress" parent={{ href: `/admin?${query}`, label: "College setup" }}
      context="Who is waiting, who has not accepted the privacy notice, who cannot sign in, and how many phones get bus alerts." />
    <section className="panel" aria-label="Summary">
      <dl className="metrics">
        <div><dt>Waiting for approval</dt><dd>{waiting}</dd></div>
        <div><dt>Accepted the notice</dt><dd>{health.consent.required ? `${health.consent.accepted} of ${health.consent.members}` : "Not required"}</dd></div>
        <div><dt>Failed sign-ins · 24 h</dt><dd>{health.failures.reduce((n, f) => n + f.failures, 0)}</dd></div>
        <div><dt>Phones with bus alerts</dt><dd>{health.phones.phones}</dd></div>
      </dl>
    </section>
    <section className="panel stack" aria-labelledby="setup-title">
      <h2 id="setup-title">Setup checklist</h2>
      <p className="meta">{steps.filter(([key]) => health.setup[key]).length} of {steps.length} done. Each step is read from the college&apos;s records, so it ticks itself when the work is done.</p>
      <ol className="items">{steps.map(([key, label, href]) => <li key={key} className="row spread">
        <span>{label}</span>
        {health.setup[key] ? <span className="tag">Done</span> : <Link href={`${href}${href.includes("?") ? "&" : "?"}${query}`}>Do this</Link>}
      </li>)}</ol>
    </section>
    <section className="panel stack" aria-labelledby="rollout-title">
      <h2 id="rollout-title">App use in the college</h2>
      <p>{health.adoption.decided} of {health.adoption.areas} areas decided · {health.adoption.confirmed} confirmed by their owner</p>
      <p>{health.adoption.trained} of {health.adoption.staff} staff trained{health.adoption.waiting ? ` · ${health.adoption.waiting} help ${health.adoption.waiting === 1 ? "request" : "requests"} waiting` : ""}</p>
      <p className="meta"><Link href={`/admin/adoption?${query}`}>Record decisions, training and replies</Link></p>
    </section>
    <section className="panel stack" aria-labelledby="privacy-title">
      <h2 id="privacy-title">Privacy and staff sign-in</h2>
      <p className="meta">Who people ask about their data, requests to delete data, and which staff accounts use a second step.</p>
      <p><Link href={`/admin/privacy?${query}`}>Open privacy and staff sign-in</Link></p>
    </section>
    <section className="panel stack" aria-labelledby="people-title">
      <h2 id="people-title">People</h2>
      {health.people.length ? <p>{health.people.map(p => `${roleLabels[p.role as keyof typeof roleLabels] ?? p.role}: ${p.n}`).join(" · ")}</p> : <p className="empty-state">No members yet.</p>}
      <p className="meta">Departments on: {health.departments.filter(d => d.active).map(d => d.name).join(", ") || "none"}. <Link href={`/admin?${query}&view=joining#pilot-departments`}>Change</Link></p>
    </section>
    <section className="panel stack" aria-labelledby="waiting-title">
      <h2 id="waiting-title">Students waiting, by section</h2>
      {health.pending.length ? <ul className="items">{health.pending.map(p => <li key={p.section}><strong>{p.section}</strong> · {p.waiting} waiting · oldest {p.oldest_hours} h
        {p.oldest_hours >= 48 ? " · remind the section’s teachers" : ""}</li>)}</ul> : <p className="empty-state">No one is waiting.</p>}
    </section>
    <section className="panel stack" aria-labelledby="failures-title">
      <h2 id="failures-title">Trouble signing in · last 24 hours</h2>
      <p className="meta">Emails of this college’s members and applicants with failed sign-ins. Repeated failures usually mean a mistyped email or an expired code.</p>
      {health.failures.length ? <ul className="items">{health.failures.map(f => <li key={f.email}>{f.email} · {f.failures} {f.failures === 1 ? "failure" : "failures"} · last {when.format(f.last)}</li>)}</ul>
        : <p className="empty-state">No failed sign-ins.</p>}
    </section>
    <section className="panel stack" aria-labelledby="retention-title">
      <h2 id="retention-title">Data clean-up</h2>
      <p className="meta">The background worker deletes short-lived personal data about once an hour. Academic records, consent and the audit log are kept.</p>
      <p className="meta">{retention?.ran_at ? `Last clean-up ${when.format(retention.ran_at)}.` : "The clean-up has not run yet. It runs while the background worker is on."}</p>
      <ul className="items">{(periods ?? []).map(p => <li key={p.table} className="stack">
        <span><strong>{p.label}</strong> · kept {p.days} {p.days === 1 ? "day" : "days"}{p.perCollege ? (p.setBy ? " (set by this college)" : " (default)") : " (same for every college)"}
          {retention?.ran_at ? ` · ${retention.deleted[p.table] ?? 0} removed last run` : ""}</span>
        {p.setBy && p.setAt && <span className="meta">Set by {p.setBy} on {when.format(p.setAt)} · {p.reason}</span>}
        {!p.perCollege && <span className="meta">Not tied to one college, so its period cannot change here.</span>}
      </li>)}</ul>
      {periods?.some(p => p.perCollege) && <details><summary>Change how long this college keeps a record</summary>
        <ActionForm action={planningAction} context={current} operation="retention-period" label="Save keep period">
          <label>Record<select name="recordClass" required defaultValue="">
            <option value="" disabled>Choose a record</option>
            {periods.filter(p => p.perCollege).map(p => <option key={p.table} value={p.table}>{p.label} · {p.floor} to {p.ceiling} days (default {p.defaultDays})</option>)}
          </select></label>
          <label>Keep for (days)<input name="days" type="number" inputMode="numeric" min={1} max={180} required /></label>
          <label>Reason<input name="reason" required maxLength={300} /></label>
        </ActionForm></details>}
      <p className="meta">Backups are not covered here: no hosted deployment or backup exists yet.</p>
    </section>
    {channels && <section className="panel stack" aria-labelledby="alerts-title">
      <h2 id="alerts-title">Phone, email and text alerts</h2>
      <p>Phone alerts: {channels.push.status.state === "live" ? "live" : "not configured"} · free browser push {channels.setting.web_push ? "on" : "off"}</p>
      <p>Email: {channels.email.status.state === "not_configured" ? "not configured" : channels.email.status.state === "test" ? "test mode" : "live"} · staff email {channels.setting.staff_email ? "on" : "off"}</p>
      <p>Text messages: {channels.sms.status.state === "not_configured" ? "not configured" : channels.sms.status.state === "test" ? "test mode" : "live"} · safety paging {channels.setting.safety_sms ? "on" : "off"}</p>
      <p className="meta"><Link href={`/admin/channels?${query}`}>Change alerts and see what was sent</Link></p>
    </section>}
    <section className="panel stack" aria-labelledby="ai-model-title">
      <h2 id="ai-model-title">AI model</h2>
      <AiModelStatus status={model} sent={modelCalls} />
      <p className="meta"><Link href={`/aura/studio?${query}`}>See the agents and their limits</Link> · <Link href={`/aura/spend?${query}`}>AI spending limits</Link></p>
    </section>
    <section className="panel stack" aria-labelledby="notice-title">
      <h2 id="notice-title">Privacy notice</h2>
      <p>{health.consent.required ? `${health.consent.members - health.consent.accepted} members have not accepted the current notice yet.` : "The notice is not required yet."} <Link href={`/admin?${query}&view=joining#privacy-notice`}>Details</Link></p>
    </section>
  </Chrome>;
}
