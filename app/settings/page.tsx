import { twelveHourFormat } from "../../lib/time-format";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { Field } from "../field";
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
import { signedInJustNow } from "../../lib/account-password";
import { PASSWORD_MIN } from "../../lib/password-rules";
import { secondStepState } from "../../lib/second-step";
import { myWrongPasswords } from "../../lib/sign-in-lock";
import { changePasswordAction, sendPasswordCode, setPasswordAction, stopSecondStep } from "../actions/account-security";
import { SecondStepSetup } from "./second-step-setup";
import { calendarFeed } from "../../lib/calendar-feed";
import { CalendarAddress } from "./calendar-address";

export const metadata = { title: "Settings" };

export default async function Settings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [{ preferences: saved, own: ownLocale, college: collegeFormat }, profile, places, publicKey] = await Promise.all([localeChoice(current), current.role === "student" ? readProfile(current, current.account) : null, workspaces(user.id), pushPublicKey()]);
  const timezone = places.find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const inCalendar = current.role === "student" || current.role === "faculty";
  const [sessions, second, wrong, feed] = await Promise.all([mySessions(), secondStepState(user.id), myWrongPasswords(user.email), calendarFeed(current)]);
  const here = sessions.find(x => x.current);
  const justIn = !second.password && !!here && await signedInJustNow(user.id, here.id);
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
      {wrong.count > 0 && wrong.last && <p role="status">{wrong.count === 1 ? "1 wrong password was" : `${wrong.count} wrong passwords were`} tried on your account in the last 30 days, the last on {twelveHourFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(wrong.last)}. {second.password ? "If that was not you, change your password." : "You sign in with an email code, so no password opens your account."}</p>}
      <form action={signOutEverywhere} data-sign-out><button className="button secondary">End sessions on all devices</button></form>
    </section>
    <section className="panel stack" aria-labelledby="password-title">
      <h2 id="password-title">Password <span className="tag">{second.password ? "Set" : "Not set"}</span></h2>
      <p className="meta">{second.password ? "To change it, give your present one. Forgot it? You can always sign in with an email code."
        : justIn ? "You sign in with an email code or Google. A password is a second way in, for when an email is slow. The email code keeps working."
        : `You sign in with an email code or Google. To add a password, first show that it is you: we email a code to ${user.email}.`}</p>
      {!second.password && !justIn && <ActionForm key="code" action={sendPasswordCode} label="Email me a code" secondary />}
      <ActionForm key="password" action={second.password ? changePasswordAction : setPasswordAction} label={second.password ? "Change password" : "Set password"}>
        <input type="hidden" name="username" autoComplete="username" value={user.email} readOnly />
        {second.password && <Field label="Present password" type="password" name="current" autoComplete="current-password" required maxLength={128} />}
        {!second.password && !justIn && <Field label="6 numbers from the email" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*[0-9]{3}[\s\-]?[0-9]{3}\s*" title="6 numbers" maxLength={12} required />}
        <Field label="New password" type="password" name="new" autoComplete="new-password" required minLength={PASSWORD_MIN} maxLength={128}
          hint={`At least ${PASSWORD_MIN} letters, numbers or signs. Three or four words that do not belong together are easy to remember and hard to guess.`} />
        <Field label="New password again" type="password" name="again" autoComplete="new-password" required minLength={PASSWORD_MIN} maxLength={128} />
      </ActionForm>
      <p className="meta">Every other device is signed out, and you get a note in your notifications.</p>
    </section>
    {second.offered && <section className="panel stack" aria-labelledby="second-step-title">
      <h2 id="second-step-title">Second step when you sign in <span className="tag">{second.on ? "On" : "Off"}</span></h2>
      <p className="meta">After your password, email code or Google, you also enter 6 numbers from an authenticator app on your phone. Someone who knows your password or can read your email still cannot get in. It is your choice.</p>
      {second.on ? <details><summary>Switch it off</summary><ActionForm action={stopSecondStep} label="Switch off the second step" secondary>
        <label>Code from your app, or one you kept<input name="code" autoComplete="one-time-code" required maxLength={20} /></label>
        {second.password && <label>Password<input type="password" name="password" autoComplete="current-password" required maxLength={128} /></label>}
      </ActionForm></details> : <SecondStepSetup password={second.password} />}
      <p className="meta">Lost your phone? Use one of the ten codes you kept. Lost those too? Another office member can switch the second step off for you after checking it is you.</p>
    </section>}
    <section className="panel stack" aria-labelledby="your-data-title">
      <h2 id="your-data-title">Your data</h2>
      <p className="meta">What the college keeps about you here and why, a copy of it, the choices you can take back, and who to ask.</p>
      <p><Link className="button secondary" href={`/settings/data?${workspaceQuery(current)}`}>Open your data</Link></p>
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
