import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { channelOverview } from "../../../lib/channel-delivery";
import { ActionForm } from "../../forms";
import { planningAction } from "../../actions/planning";
import { viewerLocale } from "../../../lib/locale-format";

const stateLabel = { not_configured: "Not configured", test: "Test mode", live: "Live" } as const;
const problemLabel: Record<string, string> = {
  switched_off: "Switched off before sending", not_configured: "Provider not configured", outcome_unknown: "Worker stopped mid-send; not retried",
  no_phone: "No phone number on file", invalid_destination: "Email or phone number not usable", not_staff: "No longer on the staff",
  handled: "Report already had an owner", auth: "Provider refused the key", rate_limited: "Provider asked to slow down",
  rejected: "Provider refused the message", provider_unavailable: "Provider unavailable", timeout: "Provider did not answer in time",
  network: "Could not reach the provider", internal: "Unexpected error",
};

const limitWord = (limit: "day" | "month" | null) => limit === "month" ? "this month's" : "today's";
const allowanceNotice = {
  warning: () => "Over 80% of the email limit is used. Staff emails will wait once their share is used.",
  staff_paused: (limit: "day" | "month" | null) => `Staff emails are paused: their share of ${limitWord(limit)} limit is used. The rest is kept for sign-in codes.`,
  reached: (limit: "day" | "month" | null) => `Email reached ${limitWord(limit)} limit. Sign-in codes cannot be sent until it resets; staff emails wait.`,
} as const;

export default async function Channels({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const overview = await channelOverview(current);
  if (!overview) notFound();
  const query = workspaceQuery(current);
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const { setting, email, sms, problems, paging, allowance } = overview;
  const rows = [
    { key: "email", name: "Staff email", on: setting.staff_email, ...email },
    { key: "sms", name: "Safety text paging", on: setting.safety_sms, ...sms },
  ];
  return <Chrome user={user} current={current} section="/admin">
    <PageHeader title="Email and text alerts" parent={{ href: `/admin/pilot-health?${query}`, label: "Pilot health" }}
      context="Send staff work updates by email, and text the office and principal when a safety report has no owner. The in-app inbox stays as it is." />
    <section className="panel stack" aria-labelledby="channels-status-title">
      <h2 id="channels-status-title">Status</h2>
      <ul className="items only-phone">{rows.map(r => <li key={r.key} className="stack">
        <div className="row spread"><strong>{r.name}</strong><span className={r.on && r.status.state === "not_configured" ? "tag tag-attention" : "tag"}>{r.on ? "On" : "Off"}</span></div>
        <p>{r.key === "email" ? "Email" : "Text messages"}: {stateLabel[r.status.state].toLowerCase()}</p>
        <p className="meta">{r.status.detail}</p>
        <p className="meta">Last 7 days: {r.counts.sent} sent · {r.counts.waiting} waiting · {r.counts.failed} failed · {r.counts.skipped} skipped</p>
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Email and text alert status">
        <thead><tr><th scope="col">Channel</th><th scope="col">College setting</th><th scope="col">Provider</th><th scope="col">Sent</th>
          <th scope="col">Waiting</th><th scope="col">Failed</th><th scope="col">Skipped</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.key}><th scope="row">{r.name}</th><td>{r.on ? "On" : "Off"}</td>
          <td>{stateLabel[r.status.state]}<br /><span className="meta">{r.status.detail}</span></td>
          <td>{r.counts.sent}</td><td>{r.counts.waiting}</td><td>{r.counts.failed}</td><td>{r.counts.skipped}</td></tr>)}</tbody>
      </table><p className="meta">Counts cover the last 7 days.</p></div>
      {rows.some(r => r.on && r.status.state === "not_configured") &&
        <p>A channel is on but its provider is not configured on this server, so its messages are skipped. The in-app alerts still arrive.</p>}
      <p className="meta">Safety paging would reach {paging.withPhone} of {paging.people} office and principal {paging.people === 1 ? "account" : "accounts"}.
        A number must start with + and the country code, for example +91.</p>
    </section>
    <section className="panel stack" aria-labelledby="channels-allowance-title">
      <h2 id="channels-allowance-title">Email limit</h2>
      {!allowance ? <p className="meta">No daily or monthly email limit applies in test mode. A limit applies once email goes through Resend.</p> : <>
        {allowance.level !== "ok" && <p role="status" className="tag tag-attention">{allowanceNotice[allowance.level](allowance.limit)}</p>}
        <ul className="items only-phone">{[
          { key: "today", name: "Today", used: allowance.today, cap: allowance.caps.daily },
          { key: "month", name: "This month", used: allowance.month, cap: allowance.caps.monthly },
        ].map(p => <li key={p.key} className="stack">
          <div className="row spread"><strong>{p.name}</strong><span className={p.used.total >= p.cap * 0.8 ? "tag tag-attention" : "tag"}>{p.used.total} of {p.cap}</span></div>
          <p className="meta">Sign-in codes {p.used.signIn} · Staff emails {p.used.staff}</p>
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Email limit">
          <thead><tr><th scope="col">Period</th><th scope="col">Sign-in codes</th><th scope="col">Staff emails</th><th scope="col">Used</th><th scope="col">Limit</th></tr></thead>
          <tbody>
            <tr><th scope="row">Today</th><td>{allowance.today.signIn}</td><td>{allowance.today.staff}</td><td>{allowance.today.total}</td><td>{allowance.caps.daily}</td></tr>
            <tr><th scope="row">This month</th><td>{allowance.month.signIn}</td><td>{allowance.month.staff}</td><td>{allowance.month.total}</td><td>{allowance.caps.monthly}</td></tr>
          </tbody>
        </table></div>
        <p>{allowance.waitingForReset === 0 ? "No staff emails are waiting for the limit to reset."
          : `${allowance.waitingForReset} staff ${allowance.waitingForReset === 1 ? "email is" : "emails are"} waiting for the limit to reset. They go out in order, oldest first.`}</p>
        <p className="meta">The day resets at {when.format(allowance.resetsAt)}. {allowance.caps.reserve} emails a day are kept for sign-in codes, so staff emails stop
          at {Math.max(allowance.caps.daily - allowance.caps.reserve, 0)} a day. The counts cover every college on this server, because they share one email account.</p>
      </>}
    </section>
    <section className="panel stack" aria-labelledby="channels-change-title">
      <h2 id="channels-change-title">Change</h2>
      <p className="meta">{setting.changed_at ? `Last changed by ${setting.changed_by ?? "a former member"} on ${when.format(setting.changed_at)}.` : "Both start off. Nothing is emailed or texted until the office switches it on."}</p>
      <ActionForm action={planningAction} context={current} operation="channels-save" label="Save alert settings">
        <label>Staff email updates
          <select name="staffEmail" defaultValue={setting.staff_email ? "on" : "off"}>
            <option value="off">Off</option><option value="on">On: email new requests, follow-ups, escalations and cases to staff</option>
          </select></label>
        <label>Safety text paging
          <select name="safetySms" defaultValue={setting.safety_sms ? "on" : "off"}>
            <option value="off">Off</option><option value="on">On: text the office and principal when a safety report has no owner</option>
          </select></label>
      </ActionForm>
      <p className="meta">Emails and texts carry only the alert&apos;s title. Staff open NEXUS to see the details. Switching a channel off stops messages that have not gone yet.</p>
    </section>
    {problems.length > 0 && <section className="panel stack" aria-labelledby="channels-problems-title">
      <h2 id="channels-problems-title">Not sent · last 7 days</h2>
      <ul className="items">{problems.map(p => <li key={`${p.channel}-${p.error_category}`}>
        {p.channel === "email" ? "Email" : "Text"}: {problemLabel[p.error_category] ?? "Other"} · {p.n}</li>)}</ul>
    </section>}
    <p><Link href={`/admin/pilot-health?${query}`}>Back to pilot health</Link></p>
  </Chrome>;
}
