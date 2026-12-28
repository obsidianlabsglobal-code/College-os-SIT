import Link from "next/link";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { volunteeringAction } from "../actions/volunteering";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { volunteeringChoices, volunteeringView, type Entry, type ManagedActivity } from "../../lib/volunteering";

const entryState: Record<Entry["state"], string> = { submitted: "Waiting for review", verified: "Verified", declined: "Declined" };
const hoursText = (hours: number) => `${hours} ${hours === 1 ? "hour" : "hours"}`;

function ReviewForm({ entry, context }: { entry: Entry; context: Parameters<typeof ActionForm>[0]["context"] }) {
  return <ActionForm action={volunteeringAction} context={context} operation="hours-review" label="Record review">
    <input type="hidden" name="entry" value={entry.id} />
    <label>Decision<select name="decision" defaultValue="verify"><option value="verify">Verify these hours</option><option value="decline">Decline</option></select></label>
    <label>Reason (needed to decline)<textarea name="note" maxLength={500} /></label>
  </ActionForm>;
}

function EntryList({ entries, context, review, empty = "No hours logged yet." }: { entries: Entry[]; context: Parameters<typeof ActionForm>[0]["context"]; review: boolean; empty?: string }) {
  if (!entries.length) return <p>{empty}</p>;
  return <ul className="items">{entries.map(e => <li key={e.id} className="stack">
    <div className="row spread"><span><strong>{e.student}</strong> · {e.served_on} · {hoursText(e.hours)}</span><span className="tag">{entryState[e.state]}</span></div>
    <p>{e.summary}</p>
    {e.review_note && <p className="meta">Reason: {e.review_note}</p>}
    {review && e.state === "submitted" && (e.mine ? <p className="meta">The college office verifies your own hours.</p> : <ReviewForm entry={e} context={context} />)}
  </li>)}</ul>;
}

function CloseForm({ activity, context }: { activity: ManagedActivity; context: Parameters<typeof ActionForm>[0]["context"] }) {
  if (activity.state !== "open") return null;
  return <ActionForm action={volunteeringAction} context={context} operation="activity-close" label="Close to new hours" secondary
    confirmation="Students can no longer log hours for this activity. Hours already logged can still be reviewed." confirmationTitle="Close activity" confirmationLabel="Close activity">
    <input type="hidden" name="activity" value={activity.id} />
  </ActionForm>;
}

export const metadata = { title: "Volunteering" };

export default async function Volunteering({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [view, choices] = await Promise.all([volunteeringView(current), volunteeringChoices(current)]);
  const query = workspaceQuery(current);
  const student = current.role === "student", office = current.role === "admin";
  const verified = view.mine.filter(e => e.state === "verified").reduce((sum, e) => sum + e.hours, 0);
  const canPublish = office ? choices.teachers.length > 0 : choices.clubs.length > 0;
  return <Chrome user={user} current={current} section="/volunteering">
    <PageHeader title="Volunteering" parent={{ href: `/?${query}`, label: "Today" }}
      context={student ? "Find service activities, log the hours you served and see what your coordinator verified. Your hours are private; verified hours show on your profile only to the people you share it with."
        : "Service activities and the hours students log. Each activity's coordinator verifies or declines hours with a reason."} />

    {student && <section className="panel stack" aria-labelledby="activities-title">
      <h2 id="activities-title">Service activities</h2>
      {view.activities.length ? <ul className="items">{view.activities.map(a => <li key={a.id} className="stack">
        <h3>{a.title}</h3>
        <p className="meta">{a.club ? `${a.club} · ` : ""}{a.starts_on} to {a.ends_on} · {a.location} · Coordinator: {a.coordinator}</p>
        <p style={{ whiteSpace: "pre-wrap" }}>{a.description}</p>
        {a.started ? <details><summary className="touch">Log hours</summary>
          <ActionForm action={volunteeringAction} context={current} operation="hours-log" label="Send hours">
            <input type="hidden" name="activity" value={a.id} />
            <label>Day you served<input type="date" name="served" required min={a.first_day} max={a.last_day} defaultValue={a.last_day} /></label>
            <label>Hours<input type="number" name="hours" required min={0.5} max={12} step={0.5} /></label>
            <label>What you did<textarea name="summary" required maxLength={500} /></label>
          </ActionForm></details> : <p className="meta">You can log hours once the activity starts.</p>}
      </li>)}</ul> : <p className="empty-state">No service activities are open right now.</p>}
    </section>}

    {student && <section className="panel stack" aria-labelledby="mine-title">
      <h2 id="mine-title">My hours</h2>
      <p>Verified: <strong>{hoursText(verified)}</strong>. <Link href={`/profile?${query}#service-title`}>See them on your profile</Link></p>
      {view.mine.length ? <>
        <ul className="items only-phone">{view.mine.map(e => <li key={e.id} className="stack">
          <div className="row spread"><strong>{e.activity}</strong><span className="tag">{entryState[e.state]}</span></div>
          <p className="meta">{e.served_on} · {hoursText(e.hours)}{e.reviewer ? ` · Reviewed by ${e.reviewer}` : ""}</p>
          {e.review_note && <p className="meta">Reason: {e.review_note}</p>}
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="My logged hours">
          <thead><tr><th scope="col">Activity</th><th scope="col">Day</th><th scope="col">Hours</th><th scope="col">Status</th><th scope="col">Reviewer and reason</th></tr></thead>
          <tbody>{view.mine.map(e => <tr key={e.id}><th scope="row">{e.activity}</th><td>{e.served_on}</td><td>{e.hours}</td><td>{entryState[e.state]}</td>
            <td>{[e.reviewer, e.review_note].filter(Boolean).join(" · ") || "Not reviewed yet"}</td></tr>)}</tbody>
        </table></div>
      </> : <p>You have not logged any hours yet.</p>}
    </section>}

    {canPublish && <section className="panel stack" aria-labelledby="publish-title">
      <h2 id="publish-title">Publish a service activity</h2>
      <details><summary className="touch">New activity</summary>
        <ActionForm action={volunteeringAction} context={current} operation="activity-publish" label="Publish activity">
          <label>Title<input name="title" required maxLength={140} /></label>
          <label>What volunteers will do<textarea name="description" required maxLength={1500} /></label>
          <label>Where<input name="location" required maxLength={200} /></label>
          <label>First day<input type="date" name="starts" required /></label>
          <label>Last day<input type="date" name="ends" required /></label>
          {office ? <>
            <label>Coordinator who verifies hours<select name="coordinator" required defaultValue="">
              <option value="" disabled>Choose a teacher</option>{choices.teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
            <label>Club (optional)<select name="club" defaultValue=""><option value="">No club</option>{choices.clubs.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          </> : <label>Club<select name="club" required>{choices.clubs.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
          {!office && <p className="meta">You will coordinate this activity and verify the hours students log.</p>}
        </ActionForm></details>
    </section>}

    {!office && view.coordinating.length > 0 && <section className="panel stack" aria-labelledby="coordinating-title">
      <h2 id="coordinating-title">Activities you coordinate</h2>
      {view.coordinating.map(a => <section key={a.id} className="stack" aria-label={a.title}>
        <h3>{a.title}</h3>
        <p className="meta">{a.state === "open" ? "Open" : "Closed"} · {a.starts_on} to {a.ends_on} · {a.pending} waiting · {hoursText(a.verified_hours)} verified</p>
        <EntryList entries={a.entries} context={current} review />
        <CloseForm activity={a} context={current} />
      </section>)}
    </section>}

    {office && <section className="panel stack" aria-labelledby="office-title">
      <h2 id="office-title">All service activities</h2>
      {view.office.length ? <>
        <ul className="items only-phone">{view.office.map(a => <li key={a.id} className="stack">
          <div className="row spread"><strong>{a.title}</strong><span className="tag">{a.state === "open" ? "Open" : "Closed"}</span></div>
          <p className="meta">{a.club ? `${a.club} · ` : ""}{a.starts_on} to {a.ends_on} · Coordinator: {a.coordinator} · {a.pending} waiting · {hoursText(a.verified_hours)} verified</p>
          <CloseForm activity={a} context={current} />
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Service activities">
          <thead><tr><th scope="col">Activity</th><th scope="col">Dates</th><th scope="col">Coordinator</th><th scope="col">Waiting</th><th scope="col">Verified hours</th><th scope="col">Status</th></tr></thead>
          <tbody>{view.office.map(a => <tr key={a.id}><th scope="row">{a.title}{a.club ? <span className="meta"> · {a.club}</span> : null}</th>
            <td>{a.starts_on} to {a.ends_on}</td><td>{a.coordinator}</td><td>{a.pending}</td><td>{a.verified_hours}</td>
            <td>{a.state === "open" ? <CloseForm activity={a} context={current} /> : "Closed"}</td></tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No service activities yet.</p>}
    </section>}

    {office && <section className="panel stack" aria-labelledby="own-title">
      <h2 id="own-title">Coordinators’ own hours</h2>
      <p className="meta">A coordinator cannot verify their own hours, so the office reviews them here.</p>
      <EntryList entries={view.ownQueue} context={current} review empty="Nothing waiting." />
    </section>}
  </Chrome>;
}
