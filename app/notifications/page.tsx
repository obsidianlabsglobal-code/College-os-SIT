import Link from "next/link";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { notificationLink } from "../experience/inbox";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { inAppOnlyKinds, preferences, rolePhoneKinds } from "../../lib/preferences";
import { alertsRightAway, inAppHistory, roleKinds } from "../../lib/automation";
import { phoneHistory, type PhoneDelivery } from "../../lib/push";
import { formats, type Formats } from "../../lib/locale-format";

// SL-011: the member's own notifications: what they receive on each channel, and what was delivered to them.
const kindLabel: Record<string, string> = { attendance_shortage: "Attendance below the minimum", attendance_digest: "Mentee attendance digest", assignment: "New assignments", reminder: "Work due soon", result: "Published results", class: "Class changes",
  correction: "Attendance corrections", case: "Cases and requests", attendance: "Attendance to record", request: "Service requests", followup: "Request follow-ups",
  escalation: "Escalations", sport: "Team selection decisions", partnership: "Agreement renewals", meeting: "Meetings moved by the organizer",
  bus: "Bus approaching your stop, delays, cancellations and replacement buses", transport: "Transport alerts (SOS, driver reports, overdue updates)",
  fee: "Fee due reminders (status only, never a payment link)", library_hold: "A library book you asked for is ready to collect",
  feedback: "Course feedback that waits for your answer", loan_due: "Library books and borrowed equipment: due soon, due today and overdue", notice: "College notices", cover: "Classes you cover for a colleague", record_watch: "Many private records opened", safety: "Safety report with no owner (always sent to the office and principal)" };

type Entry = { key: string; title: string; href: string; channel: string; at: Date; status: string; attention: boolean };

function phoneStatus(m: PhoneDelivery, f: Formats): Pick<Entry, "status" | "attention"> {
  if (m.fetched_at) return { status: `Shown on your phone ${f.dateTime(m.fetched_at)}`, attention: false };
  if (m.phone_state === "muted") return { status: "Not sent to your phone: you turned this off", attention: true };
  if (m.phone_state === "sent") return { status: `Sent to your phone ${f.dateTime(m.phone_attempted_at!)}`, attention: false };
  if (m.phone_state === "failed") return { status: m.retrying ? "Failed so far: NEXUS will try your phone again" : "Failed: your phone could not be reached", attention: true };
  if (m.phone_state === "skipped") return { status: m.error_category === "switched_off" ? "Not sent to your phone: your college switched phone alerts off"
    : m.error_category === "not_configured" ? "Not sent to your phone: phone alerts are not set up on this server"
    : m.error_category === "handled" ? "Not sent to your phone: someone already took it on" : "Not sent to your phone", attention: false };
  if (m.phone_state === "no_phone") return { status: "Not sent: no phone is set up for alerts", attention: true };
  return { status: "Waiting for your phone to check in", attention: false };
}

export const metadata = { title: "Notifications" };

export default async function Notifications({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [saved, inApp, phone, places, quick] = await Promise.all([preferences(current), inAppHistory(current), phoneHistory(current), workspaces(user.id), alertsRightAway(current.institution)]);
  // Reminders are written at night. Where alerts go out through the day they reach phones after 7 AM, so the phone switch does something again.
  const inAppOnly = quick ? [] : inAppOnlyKinds;
  const timezone = places.find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const f = formats(saved.locale, timezone);
  const query = workspaceQuery(current);
  const appKinds = roleKinds[current.role], phoneKinds = rolePhoneKinds[current.role];
  const entries: Entry[] = [
    ...inApp.map(n => ({ key: `app-${n.id}`, title: n.title, href: notificationLink(n, query), channel: "In the app", at: n.created_at,
      status: n.muted ? "Hidden: you turned this off" : n.read_at ? `Delivered, read ${f.dateTime(n.read_at)}` : "Delivered, not read yet", attention: n.muted })),
    ...phone.map(m => ({ key: `phone-${m.id}`, title: m.title, href: m.url, channel: "Phone", at: m.created_at, ...phoneStatus(m, f) })),
  ].sort((a, b) => +b.at - +a.at).slice(0, 50);
  return <Chrome user={user} current={current} section="/settings">
    <PageHeader title="Notifications" parent={{ href: `/settings?${query}`, label: "Settings" }}
      context="What NEXUS sends you in this workspace, and what happened to each one. Only you see this page." />
    <section className="panel stack notification-choices" aria-labelledby="receive-title">
      <h2 id="receive-title">What you receive</h2>
      <p className="meta">Turning something off hides it for you only; the record itself is unchanged. NEXUS does not send email or text messages for notifications.</p>
      <ActionForm action={planningAction} context={current} operation="subscriptions-save" label="Save notification choices">
        {appKinds.map(kind => <fieldset key={kind}><legend>{kindLabel[kind] ?? kind}</legend>
          <label><input type="checkbox" name="in_app" value={kind} defaultChecked={!saved.muted_kinds.includes(kind)} /> In the app</label>
          {inAppOnly.includes(kind) ? <><p className="meta">In the app only. These reminders are prepared at night, when NEXUS does not wake phones.</p>
            {!saved.muted_push_kinds.includes(kind) && <input type="hidden" name="phone" value={kind} />}</>
            : phoneKinds.includes(kind) ? <label><input type="checkbox" name="phone" value={kind} defaultChecked={!saved.muted_push_kinds.includes(kind)} /> On your phone</label>
            : <p className="meta">Not sent to phones</p>}
        </fieldset>)}
        {phoneKinds.filter(kind => !appKinds.includes(kind)).map(kind => <fieldset key={kind}><legend>{kindLabel[kind]}</legend>
          <p className="meta">{kind === "notice" ? "Notices always show in the app" : "Always listed in your history below"}</p>
          <label><input type="checkbox" name="phone" value={kind} defaultChecked={!saved.muted_push_kinds.includes(kind)} /> On your phone</label>
        </fieldset>)}
      </ActionForm>
      {phoneKinds.some(kind => !inAppOnly.includes(kind)) && <p className="meta">Phone alerts also need this phone turned on under <Link href={`/settings?${query}#phone-alerts`}>Settings</Link>{current.role === "student" ? ", and bus alerts turned on in Transport" : ""}.</p>}
    </section>
    <section className="panel stack delivery-history" aria-labelledby="history-title">
      <h2 id="history-title">Delivery history</h2>
      <p className="meta">Your latest 50 notifications. Phone messages are kept for about a week.</p>
      {entries.length ? <>
        <ul className="items only-phone" aria-label="Delivery history">{entries.map(e => <li key={e.key} className="stack">
          <div className="row spread"><Link href={e.href}>{e.title}</Link><span className="tag">{e.channel}</span></div>
          <p className="meta"><time dateTime={e.at.toISOString()}>{f.dateTime(e.at)}</time></p>
          <p><span className={e.attention ? "tag tag-attention" : "tag"}>{e.status}</span></p>
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Delivery history">
          <thead><tr><th scope="col">Notification</th><th scope="col">Channel</th><th scope="col">Sent</th><th scope="col">What happened</th></tr></thead>
          <tbody>{entries.map(e => <tr key={e.key}><td><Link href={e.href}>{e.title}</Link></td><td>{e.channel}</td>
            <td><time dateTime={e.at.toISOString()}>{f.dateTime(e.at)}</time></td><td><span className={e.attention ? "tag tag-attention" : "tag"}>{e.status}</span></td></tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">Nothing has been sent to you in this workspace yet.</p>}
    </section>
  </Chrome>;
}
