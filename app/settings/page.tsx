import { twelveHourFormat } from "../../lib/time-format";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { localeChoice } from "../../lib/preferences";
import { readProfile } from "../../lib/student-life";
import { formatLocales, formats, localeLabels } from "../../lib/locale-format";
import Link from "next/link";
import { pushPublicKey } from "../../lib/push";
import { PushToggle } from "../experience/push-toggle";
import { signOutEverywhere } from "../actions/session";
import { mySessions } from "../../lib/my-sessions";
import { calendarFeed } from "../../lib/calendar-feed";
import { CalendarAddress } from "./calendar-address";

export default async function Settings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [{ preferences: saved, own: ownLocale, college: collegeFormat }, profile, places, publicKey] = await Promise.all([localeChoice(current), current.role === "student" ? readProfile(current, current.account) : null, workspaces(user.id), pushPublicKey()]);
  const timezone = places.find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const inCalendar = current.role === "student" || current.role === "faculty";
  const [sessions, feed] = await Promise.all([mySessions(), calendarFeed(current)]);
  const moment = formats(saved.locale, timezone).dateTime;
  // A fixed moment and amount, so each choice shows how it looks.
  const example = (locale: string) => { const f = formats(locale, timezone); return `${f.dateTime(new Date("2026-11-30T10:15:00Z"))} · ${f.number(123456.5)}`; };
  return <Chrome user={user} current={current} section="/settings">
    <PageHeader title="Settings" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context="Your own choices for this institution. They change what you see, never what others can do." />
    <section className="panel stack" data-art="lattice" aria-labelledby="settings-title">
      <h2 id="settings-title">Display, format and discovery</h2>
      <ActionForm action={planningAction} context={current} operation="preferences-save" label="Save preferences">
        <fieldset><legend>Display</legend>
          <label><input type="checkbox" name="large_text" defaultChecked={saved.large_text} /> Larger text</label>
          <label><input type="checkbox" name="reduced_motion" defaultChecked={saved.reduced_motion} /> Reduce motion</label>
        </fieldset>
        {current.role === "student" && <fieldset><legend>Discovery</legend>
          <label><input type="checkbox" name="discoverable" defaultChecked={saved.discoverable} /> Show my name to classmates in study groups</label>
        </fieldset>}
        {current.role !== "student" && <input type="hidden" name="discoverable" value={saved.discoverable ? "on" : ""} />}
        <label>Date and number format
          <select name="locale" defaultValue={saved.locale} aria-describedby="locale-hint">
            {formatLocales.map(l => <option key={l} value={l}>{localeLabels[l]}{l === collegeFormat ? " (college format)" : ""}: {example(l)}</option>)}
          </select></label>
        <p id="locale-hint" className="meta">Changes how dates, times and numbers are written for you. Words on screen stay in English. {ownLocale
          ? "Pick the college format to follow the college again." : "You follow the college format; if the office changes it, yours changes too."}</p>
      </ActionForm>
      <p><Link className="button secondary" href={`/notifications?${workspaceQuery(current)}`}>Notifications and delivery history</Link></p>
    </section>
    {current.role === "student" && <section className="panel stack" aria-labelledby="interests-title">
      <h2 id="interests-title">Interests</h2>
      <p className="meta">Saved on your profile. Suggestions for projects, mentors and openings use them; who can read them follows your profile visibility.</p>
      <ActionForm action={planningAction} context={current} operation="interests-save" label="Save interests">
        <label>Your interests<input name="interests" maxLength={300} defaultValue={profile?.interests ?? ""} placeholder="For example: robotics, embedded systems, debating" /></label>
      </ActionForm>
    </section>}
    <section className="panel stack" aria-labelledby="devices-title">
      <h2 id="devices-title">Shared or lost phone</h2>
      <p className="meta">Sessions end by themselves 30 days after they were last used. If you signed in on a shared or lost phone, end every session now; you will sign in again with an email code.</p>
      {sessions.length > 0 && <h3>Where you are signed in</h3>}
      {sessions.length > 0 && <ul className="items nx-timeline">{sessions.map(x => <li key={x.id}>
        <strong>{x.device}</strong>{x.current && <> <span className="tag">This device</span></>}
        <p className="meta">Signed in {twelveHourFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(x.started)} · last used {twelveHourFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(x.active)} · ends {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: timezone }).format(x.expires)}</p>
      </li>)}</ul>}
      <form action={signOutEverywhere} data-sign-out><button className="button secondary">End sessions on all devices</button></form>
    </section>
    {publicKey && <section className="panel stack" aria-labelledby="phone-alerts">
      <h2 id="phone-alerts">Phone alerts</h2>
      {current.role === "student" && <p>This phone tells you when a class is cancelled, moved or in a new room, when work is due within a day, and when your bus is near.</p>}
      <p className="meta">Bus alerts come about 15, 10, 5 and 2 minutes before your stop, and when the transport office posts a notice about your bus. The notification service never sees the message; your phone fetches it from NEXUS.</p>
      {current.role === "student" && <p className="meta">No ringing for classes and work from 9 PM to 7 AM. A change to a class before 10 the next morning may ring until 10 PM and from 6 AM.</p>}
      <PushToggle publicKey={publicKey} context={{ institution: current.institution, role: current.role }} />
      <p><Link href={`/notifications?${workspaceQuery(current)}#receive-title`}>Choose which alerts ring this phone</Link></p>
    </section>}
    {inCalendar && <section className="panel stack" aria-labelledby="calendar-address">
      <h2 id="calendar-address">Your classes in your phone&apos;s calendar</h2>
      <p>Your classes, exams, deadlines and holidays, kept up to date by themselves. Only subjects, rooms and times. Anyone who has the address can see them, so keep it to yourself.</p>
      {feed && <p className="meta">Your address was made {moment(feed.created_at)}. {feed.last_read_at ? `A calendar last read it ${moment(feed.last_read_at)}.` : "No calendar has read it yet."} A new address stops the old one.</p>}
      <CalendarAddress context={{ institution: current.institution, role: current.role }} active={Boolean(feed)} />
      <ul className="meta">
        <li>iPhone: make the address, press Add on iPhone, then Subscribe.</li>
        <li>Android: on a computer open calendar.google.com, press + beside Other calendars, choose From URL and paste the address. It then shows in the Calendar app on your phone.</li>
      </ul>
    </section>}
  </Chrome>;
}
