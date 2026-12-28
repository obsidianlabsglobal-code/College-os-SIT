import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { WorkflowError } from "../../../lib/assignments";
import { auth } from "../../../lib/auth";
import type { RequestCategory } from "../../../lib/connected";
import {
  guardianAttendance, guardianMeetings, guardianMessages, guardianNotices, guardianOverview, guardianProgress, guardianRequests, guardianTransport,
  relationshipLabel, type GuardianActor, type RecordType,
} from "../../../lib/guardian";
import { recordOpened } from "../../../lib/record-access";
import { viewerLocale } from "../../../lib/locale-format";
import { shared, sharedOrder } from "../shared";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { guardianSelf } from "../../actions/guardian";
import { Meter } from "../../experience/design-charts";
import { WeekBars } from "../../experience/services-charts";
import { SlotPicker, type Slot } from "./slot-picker";
import { GuardianTripCards } from "../../experience/campus3-charts";
import { GuardianBusMapCard } from "../../experience/guardian-bus";
import { guardianBusMap } from "../../../lib/transport/guardian-map";
import { guardianBus } from "../../../lib/transport/bus-list";
import { BusSlab, parentNoMapLine } from "../../transport/your-bus";
import { AlertsPrompt } from "../../transport/alerts-prompt";
import { pushPublicKey } from "../../../lib/push";
import { guardianBusAlerts } from "../../../lib/transport/bus-alerts";
import { wallTime, clockTime as wallClock } from "../../../lib/time-format";

const ZONE = "Asia/Kolkata";
const isoDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(d);
const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** Row 141: the attendance rows the guardian is already shown, grouped by week (Monday first). */
function attendanceWeeks(rows: readonly { day: string; status: string }[]) {
  const weeks = new Map<string, { present: number; recorded: number }>();
  for (const row of rows) {
    const date = new Date(`${row.day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const key = date.toISOString().slice(0, 10);
    const week = weeks.get(key) ?? { present: 0, recorded: 0 };
    week.recorded++;
    if (row.status === "present") week.present++;
    weeks.set(key, week);
  }
  return [...weeks].sort(([a], [b]) => a.localeCompare(b)).map(([key, week]) => ({ key, label: shortDay(key), ...week }));
}

/** Row 145: four college-hour times on each of the next five weekdays that the request rules allow (12 hours to 60 days ahead). */
function suggestedSlots(busy: readonly Date[]) {
  const now = Date.now(), days: { label: string; slots: Slot[] }[] = [];
  const today = isoDay(new Date());
  for (let ahead = 1; ahead <= 12 && days.length < 5; ahead++) {
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + ahead);
    if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
    const iso = date.toISOString().slice(0, 10);
    const slots = ["10:00", "11:30", "14:00", "15:30"].map(time => ({ value: `${iso}T${time}`, time, at: Date.parse(`${iso}T${time}:00+05:30`) }))
      .filter(slot => slot.at > now + 12 * 3_600_000)
      .map(slot => ({ value: slot.value, time: slot.time, taken: busy.some(b => Math.abs(b.getTime() - slot.at) < 3_600_000) }));
    if (slots.length) days.push({ label: date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }), slots });
  }
  return days;
}

const categoryLabel: Record<RequestCategory, string> = { enrollment_letter: "Enrollment letter", examinations: "Examinations", fees: "Fees and payments",
  library: "Library", transport: "Transport", other: "Something else" };
const requestStatus: Record<string, string> = { submitted: "Submitted", in_progress: "In progress", resolved: "Resolved", declined: "Declined" };
const tripStatus: Record<string, string> = { scheduled: "Scheduled", preparing: "Getting ready", active: "On the way", paused: "Stopped for safety",
  delayed: "Delayed", completed: "Arrived", cancelled: "Cancelled" };
const meetingState: Record<string, string> = { requested: "Waiting for the teacher", accepted: "Accepted", declined: "Declined", cancelled: "Cancelled",
  held: "Held", missed: "Missed" };

export const metadata = { title: "A student you follow" };

// GU-005 to GU-011: one granted record type per page view. Each view re-checks access and is audited (lib/guardian.ts).
export default async function GuardianStudent({ params, searchParams }: { params: Promise<{ link: string }>; searchParams: Promise<{ view?: string }> }) {
  const [{ link }, { view }] = await Promise.all([params, searchParams]);
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect(`/login/code?next=${encodeURIComponent(`/guardian/${link}`)}`);
  const user = session.user;
  const actor: GuardianActor = { id: user.id, email: user.email };
  const overview = await guardianOverview(actor, link);
  const back = <p><Link href="/guardian">Back to your home page</Link></p>;
  if (!overview) return <Chrome user={user} current={null}>
    <section className="panel stack" aria-labelledby="not-shared"><h1 id="not-shared">Nothing to show</h1>
      <p>This student is not sharing anything with you right now.</p>{back}</section>
  </Chrome>;
  const chosen: RecordType = overview.types.includes(view as RecordType) ? view as RecordType : sharedOrder.find(t => overview.types.includes(t))!;
  const when = (d: Date) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(d);
  let body: ReactNode;
  try {
    body = await section(actor, overview.link, chosen, when, overview.student);
    if (chosen === "progress" || chosen === "attendance") await recordOpened({ institution: overview.institution, account: actor.id, role: "guardian" }, chosen === "progress" ? "marks" : "attendance", [overview.student_id]);
  } catch (error) {
    if (!(error instanceof WorkflowError)) throw error;
    body = <p>This is no longer shared with you.</p>;
  }
  return <Chrome user={user} current={null}>
    <section className="panel stack" aria-labelledby="student-name">
      <h1 id="student-name">{overview.student}</h1>
      <p className="meta">{overview.college} · you are their {relationshipLabel[overview.relationship].toLowerCase()} · shared until {when(overview.expires_at)}</p>
      <nav className="row" aria-label="Shared records">{sharedOrder.filter(t => overview.types.includes(t)).map(t => <Link key={t} href={`/guardian/${overview.link}?view=${t}`}
        className={t === chosen ? "button" : "button secondary"} aria-current={t === chosen ? "page" : undefined}>{shared[t].what}</Link>)}</nav>
    </section>
    <section className="panel stack" aria-label={shared[chosen].what}>
      <h2>{shared[chosen].what}</h2>
      {body}
    </section>
    {back}
  </Chrome>;
}

async function section(actor: GuardianActor, link: string, type: RecordType, when: (d: Date) => string, student: string): Promise<ReactNode> {
  switch (type) {
    case "progress": {
      const p = await guardianProgress(actor, link);
      return p.results ? <><p>{p.percent}% overall: {p.marks} of {p.max} marks from {p.results} published result{p.results === 1 ? "" : "s"} in {p.courses.join(", ")}.</p>
        <Meter value={p.marks} max={p.max} family="lavender" label={`${p.percent}% of marks so far`} /></>
        : <p className="empty-state">No published results on current courses yet.</p>;
    }
    case "attendance": {
      const rows = await guardianAttendance(actor, link);
      const present = rows.filter(r => r.status === "present").length;
      return <>{rows.length ? <p>Present in {present} of {rows.length} recorded classes in the last 60 days.</p> : <p className="empty-state">No classes recorded in the last 60 days.</p>}
        <WeekBars title="Attendance week by week" weeks={attendanceWeeks(rows)} />
        <ul className="items nx-timeline">{rows.map((r, i) => <li key={i}>{r.day} {r.time} · {r.course} · <strong>{r.status === "present" ? "Present" : "Absent"}</strong></li>)}</ul></>;
    }
    case "notices": {
      const rows = await guardianNotices(actor, link);
      return rows.length ? rows.map(n => <article key={n.id} className="stack"><h3>{n.title}</h3><p className="meta">{when(n.published_at)}</p>
        <p className="prose-text">{n.body}</p></article>) : <p className="empty-state">No notices for guardians right now.</p>;
    }
    case "transport": {
      const [t, bus, alerts] = await Promise.all([guardianTransport(actor, link), guardianBus(actor, link), guardianBusAlerts(actor, link)]);
      // Row 147: the bus on the map, only during the student's own trip in progress (and only when the college's
      // NEXUS_GUARDIAN_BUS_MAP_ENABLED switch is on). Before and after the trip it is null and only the status card shows.
      const map = t.route ? await guardianBusMap(actor, link) : null;
      // The college's bus list: the child's bus, stop and pickup time with the stop rail; the live map stays one tap away.
      const card = bus && <div className="stack">
        <BusSlab heading={`${student}’s bus`} headingId="guardian-bus-list" level={3} data={bus} stopLabel="Pickup stop"
          live={bus.liveTrip && map ? map.stops : null} owner={`${student}’s`} share={false} mapHref={map ? "#guardian-bus-heading" : null} streetMap />
        {!map && <p className="meta">{parentNoMapLine}</p>}
        <AlertsPrompt publicKey={await pushPublicKey()} target={{ guardianLink: link }} />
        {alerts.length > 0 && <section className="panel stack" aria-labelledby="guardian-bus-alerts"><h3 id="guardian-bus-alerts">Bus alerts today</h3>
          <ul className="items">{alerts.map(a => <li key={a.id}>{a.title} · {wallClock(a.at)}</li>)}</ul></section>}
      </div>;
      if (!t.route) return card ?? <p>The student has not chosen a bus route.</p>;
      // Row 146: a status card per trip with its times and state.
      return <>{card}<p>Route: <strong>{t.route}</strong></p>
        {map && <GuardianBusMapCard map={map} student={student} refreshHref={`/guardian/${link}?view=transport`} />}
        <GuardianTripCards route={t.route} trips={t.trips} />
        {t.trips.length ? <ul className="items">{t.trips.map((trip, i) => <li key={i}>Leaves {wallTime(trip.departs)} · reaches college {wallTime(trip.arrives)} · <strong>{tripStatus[trip.status] ?? trip.status}</strong></li>)}</ul>
          : <p className="empty-state">No trips on this route today.</p>}</>;
    }
    case "service_requests": {
      const r = await guardianRequests(actor, link);
      return <>
        <ActionForm action={guardianSelf} operation="raise-request" once label="Send request">
          <input type="hidden" name="link" value={link} />
          <label>Kind of request<select name="category" required>{r.categories.map(c => <option key={c} value={c}>{categoryLabel[c]}</option>)}</select></label>
          <label>What do you need?<textarea name="description" required maxLength={4000} /></label>
        </ActionForm>
        <h3>Requests you sent</h3>
        {!r.requests.length && <p>None yet.</p>}
        <ul className="items nx-timeline">{r.requests.map(q => <li key={q.id}><strong>{categoryLabel[q.category]}</strong> · {requestStatus[q.status]} · <span className="meta">{when(q.created_at)}</span>
          <p className="prose-text">{q.description}</p>{q.outcome && <p className="prose-text">Outcome: {q.outcome}</p>}</li>)}</ul></>;
    }
    case "messages": {
      const threads = await guardianMessages(actor, link);
      if (!threads.length) return <p>The student has no current teachers to contact.</p>;
      return threads.map(t => <article key={t.faculty} className="stack" aria-label={`Conversation with ${t.name}`}>
        <h3>{t.name} · {t.role}</h3>
        <ul className="items">{t.messages.map(m => <li key={m.id}><strong>{m.mine ? "You" : t.name}</strong> · <span className="meta">{when(m.sent_at)}</span>
          <p className="prose-text">{m.body}</p></li>)}</ul>
        <ActionForm action={guardianSelf} operation="message" label="Send message">
          <input type="hidden" name="link" value={link} /><input type="hidden" name="faculty" value={t.faculty} />
          <label>Message to {t.name}<textarea name="body" required maxLength={2000} /></label>
        </ActionForm>
      </article>);
    }
    case "meetings": {
      const m = await guardianMeetings(actor, link);
      return <>
        {m.teachers.length ? <ActionForm action={guardianSelf} operation="request-meeting" label="Request meeting">
          <input type="hidden" name="link" value={link} />
          <label>Teacher<select name="faculty" required>{m.teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Topic<input name="topic" required minLength={3} maxLength={300} /></label>
          <label>Preferred time (college time)<input type="datetime-local" name="at" required /></label>
          <SlotPicker days={suggestedSlots(m.meetings.filter(x => x.state === "requested" || x.state === "accepted").map(x => new Date(x.starts_at)))} />
        </ActionForm> : <p>The student has no current teachers to meet.</p>}
        <h3>Your meetings</h3>
        {!m.meetings.length && <p>None yet.</p>}
        <ul className="items">{m.meetings.map(x => <li key={x.id} className="stack"><span><strong>{x.teacher}</strong> · {when(x.starts_at)} · {meetingState[x.state]}
          {x.place ? ` · ${x.place}` : ""}{x.note ? ` · ${x.note}` : ""}</span><span className="prose-text">{x.topic}</span>
          {(x.state === "requested" || x.state === "accepted") && x.starts_at > new Date() && <ActionForm action={guardianSelf} operation="cancel-meeting" label="Cancel meeting" secondary>
            <input type="hidden" name="link" value={link} /><input type="hidden" name="meeting" value={x.id} />
          </ActionForm>}</li>)}</ul></>;
    }
  }
}
