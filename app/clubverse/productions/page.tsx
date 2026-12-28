import { PageHeader } from "../../page-header";
import { DoneNotice } from "../../done-notice";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { productionAction } from "../../actions/productions";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { localeDateFormat } from "../../../lib/locale-format";
import { productionsView, type Part, type Production, type Request } from "../../../lib/cultural-productions";

// SL-003: upcoming cultural productions with rehearsals and parts; club officers record them and decide requests.
const kindLabel: Record<Part["kind"], string> = { cast: "Cast", crew: "Crew" };
const stateLabel: Record<Request["state"], string> = { requested: "Waiting for the club", accepted: "Accepted", declined: "Declined" };
const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const time = localeDateFormat({ timeStyle: "short", timeZone: "Asia/Kolkata" });
const left = (p: Part) => Math.max(0, p.places - p.taken);
const mine = (p: Part) => p.my_state ? `${stateLabel[p.my_state]}${p.my_reason ? ` · ${p.my_reason}` : ""}` : left(p) ? "Not asked" : "Full";

function Schedule({ show }: { show: Production }) {
  if (!show.rehearsals.length) return <p className="meta">No rehearsals scheduled yet.</p>;
  return <>
    <ul className="items only-phone">{show.rehearsals.map(r => <li key={r.id}>
      <strong>{when.format(new Date(r.starts_at))} to {time.format(new Date(r.ends_at))}</strong><p className="meta">{r.location}</p></li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={`Rehearsals for ${show.title}`}>
      <thead><tr><th scope="col">Starts</th><th scope="col">Ends</th><th scope="col">Where</th></tr></thead>
      <tbody>{show.rehearsals.map(r => <tr key={r.id}><th scope="row">{when.format(new Date(r.starts_at))}</th><td>{time.format(new Date(r.ends_at))}</td><td>{r.location}</td></tr>)}</tbody>
    </table></div>
  </>;
}

function Parts({ show, student }: { show: Production; student: boolean }) {
  if (!show.parts.length) return <p className="meta">The club has not listed any parts yet.</p>;
  return <>
    <ul className="items only-phone">{show.parts.map(p => <li key={p.id} className="stack">
      <div className="row spread"><strong>{p.name}</strong><span className="tag">{kindLabel[p.kind]}</span></div>
      <p className="meta">{left(p)} of {p.places} {p.places === 1 ? "place" : "places"} left{student ? ` · ${mine(p)}` : ""}</p></li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label={`Parts in ${show.title}`}>
      <thead><tr><th scope="col">Part</th><th scope="col">Type</th><th scope="col">Places left</th>{student && <th scope="col">My request</th>}</tr></thead>
      <tbody>{show.parts.map(p => <tr key={p.id}><th scope="row">{p.name}</th><td>{kindLabel[p.kind]}</td><td>{left(p)} of {p.places}</td>{student && <td>{mine(p)}</td>}</tr>)}</tbody>
    </table></div>
  </>;
}

export const metadata = { title: "Cultural productions" };

export default async function Productions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const view = await productionsView(current);
  const query = workspaceQuery(current);
  const student = current.role === "student";
  return <Chrome user={user} current={current} section="/clubverse">
    <PageHeader title="Cultural productions" parent={{ href: `/clubverse?${query}`, label: "Clubverse" }}
      context={student ? "Plays, dance and music shows that cultural clubs are preparing. See the rehearsal schedule and ask for a part on stage or in the crew; the club decides."
        : "Productions that cultural clubs are preparing, with their rehearsals and the parts they need."} />
    <DoneNotice done={params.done} messages={{ request: "Request sent to the club.", decide: "Decision recorded." }} />

    <section className="panel stack" aria-labelledby="upcoming-productions">
      <h2 id="upcoming-productions">Upcoming productions</h2>
      {view.upcoming.length ? <ul className="items">{view.upcoming.map(show => {
        const open = show.parts.filter(p => !p.my_state && left(p) > 0);
        return <li key={show.id}><article aria-label={show.title} className="stack">
          <h3>{show.title}</h3>
          <p className="meta">{show.club} · {show.venue} · Performance: {when.format(new Date(show.performs_at))}</p>
          <p style={{ whiteSpace: "pre-wrap" }}>{show.summary}</p>
          <h4>Rehearsals</h4><Schedule show={show} />
          <h4>Parts</h4><Parts show={show} student={student} />
          {student && open.length > 0 && <details><summary className="touch">Ask for a part</summary>
            <ActionForm action={productionAction} context={current} operation="request" label="Send request">
              <label>Part<select name="part" required>{open.map(p => <option key={p.id} value={p.id}>{p.name} ({kindLabel[p.kind]})</option>)}</select></label>
              <label>Anything the club should know (optional)<textarea name="note" maxLength={500} /></label>
            </ActionForm></details>}
        </article></li>;
      })}</ul> : <p className="empty-state">No upcoming productions right now.</p>}
    </section>

    {view.clubs.length > 0 && <section className="panel stack" aria-labelledby="record-production">
      <h2 id="record-production">Record a production</h2>
      <details><summary className="touch">New production</summary>
        <ActionForm action={productionAction} context={current} operation="production" label="Record production">
          <label>Club<select name="club" required>{view.clubs.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>Title<input name="title" required maxLength={140} /></label>
          <label>What it is about<textarea name="summary" required maxLength={1500} /></label>
          <label>Venue<input name="venue" required maxLength={200} /></label>
          <label>Performance starts<input type="datetime-local" name="performs" required /></label>
        </ActionForm></details>
    </section>}

    {view.managing.length > 0 && <section className="panel stack" aria-labelledby="club-productions">
      <h2 id="club-productions">Your club&apos;s productions</h2>
      {view.managing.map(show => {
        const requests = show.parts.flatMap(p => p.requests.map(r => ({ ...r, part: p })));
        const waiting = requests.filter(r => r.state === "requested" && r.student_id !== current.account);
        return <section key={show.id} className="stack" aria-label={`Manage ${show.title}`}>
          <h3>{show.title}</h3>
          <p className="meta">{show.club} · Performance: {when.format(new Date(show.performs_at))} · {show.rehearsals.length} upcoming rehearsals · {show.parts.length} parts</p>
          <details><summary className="touch">Add a rehearsal</summary>
            <ActionForm action={productionAction} context={current} operation="rehearsal" label="Add rehearsal">
              <input type="hidden" name="production" value={show.id} />
              <label>Rehearsal starts<input type="datetime-local" name="starts" required /></label>
              <label>Rehearsal ends<input type="datetime-local" name="ends" required /></label>
              <label>Where<input name="location" required maxLength={200} /></label>
            </ActionForm></details>
          <details><summary className="touch">Add a part</summary>
            <ActionForm action={productionAction} context={current} operation="part" label="Add part">
              <input type="hidden" name="production" value={show.id} />
              <label>Cast or crew<select name="kind" defaultValue="cast"><option value="cast">Cast</option><option value="crew">Crew</option></select></label>
              <label>Part name<input name="name" required maxLength={100} /></label>
              <label>Places<input type="number" name="places" required min={1} max={200} defaultValue={1} /></label>
            </ActionForm></details>
          <h4>Requests</h4>
          {requests.length ? <>
            <ul className="items only-phone">{requests.map(r => <li key={`${r.part.id}:${r.student_id}`} className="stack">
              <div className="row spread"><strong>{r.student}</strong><span className="tag">{stateLabel[r.state]}</span></div>
              <p className="meta">{r.part.name} ({kindLabel[r.part.kind]}){r.note ? ` · ${r.note}` : ""}{r.reason ? ` · Reason: ${r.reason}` : ""}</p></li>)}</ul>
            <div className="table-scroll only-laptop"><table aria-label={`Requests for ${show.title}`}>
              <thead><tr><th scope="col">Student</th><th scope="col">Part</th><th scope="col">Note</th><th scope="col">Status</th></tr></thead>
              <tbody>{requests.map(r => <tr key={`${r.part.id}:${r.student_id}`}><th scope="row">{r.student}</th><td>{r.part.name} ({kindLabel[r.part.kind]})</td>
                <td>{r.note ?? "None"}</td><td>{stateLabel[r.state]}{r.reason ? ` · ${r.reason}` : ""}</td></tr>)}</tbody>
            </table></div>
          </> : <p className="empty-state">No requests yet.</p>}
          {waiting.length > 0 && <ActionForm action={productionAction} context={current} operation="decide" label="Record decision">
            <label>Request<select name="request" required>{waiting.map(r => <option key={`${r.part.id}:${r.student_id}`} value={`${r.part.id}|${r.student_id}`}>
              {r.student} · {r.part.name} ({left(r.part)} {left(r.part) === 1 ? "place" : "places"} left)</option>)}</select></label>
            <label>Decision<select name="decision" defaultValue="accepted"><option value="accepted">Accept</option><option value="declined">Decline</option></select></label>
            <label>Reason (needed to decline)<textarea name="reason" maxLength={500} /></label>
          </ActionForm>}
          {requests.some(r => r.state === "requested" && r.student_id === current.account) && <p className="meta">Another officer of the club decides your own request.</p>}
        </section>;
      })}
    </section>}
  </Chrome>;
}
