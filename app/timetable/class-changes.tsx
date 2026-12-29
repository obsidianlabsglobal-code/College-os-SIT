import { ActionForm } from "../forms";
import { classChangeAction } from "../actions/class-changes";
import type { ClassChangeRequest, DutyChangeRequest } from "../../lib/class-change-requests";
import type { TeachingLimit } from "../../lib/teaching-limits";
import type { Scope } from "../../lib/scope";
import { localeDateFormat } from "../../lib/locale-format";

const status = { pending: "Waiting for the office", approved: "Approved, class moved", rejected: "Not approved" } as const;
const dutyStatus = { pending: "Waiting for the exam cell", approved: "Approved, duty changed", rejected: "Not approved" } as const;
export const wall = (value: string) => localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(`${value}:00Z`));
const clock = (value: string) => localeDateFormat({ timeStyle: "short", timeZone: "UTC" }).format(new Date(`${value}:00Z`));
const span = (start: string | null, end: string | null) => start && end ? `${wall(start)} to ${clock(end)}` : null;
// What the teacher asked for, in plain words: a new time, a new room or both.
const asked = (r: ClassChangeRequest) => [span(r.requested_start, r.requested_end), r.requested_room && `room ${r.requested_room}`].filter(Boolean).join(" in ")
  .replace(/^room/, "Room");
const dutyAsked = (r: DutyChangeRequest) => r.kind === "swap" ? `Swap with ${r.swap_with}` : `Move to ${span(r.requested_start, r.requested_end)}`;

// AGFT-007: the office decides teachers' class-change requests; a teacher sees their own. Nothing moves until approval.
/** The one an alert or My work opened stands first and is marked; it shows twice (cards on a phone, a table on a laptop), so it has no address of its own. */
const chosenFirst = <T extends { id: string }>(requests: T[], chosen?: string) => [...requests].sort((a, b) => Number(b.id === chosen) - Number(a.id === chosen));
const mark = (id: string, chosen?: string) => id === chosen ? "true" as const : undefined;

export function ClassChanges({ requests: all, current, timezone, chosen }: { requests: ClassChangeRequest[]; current: Scope; timezone: string; chosen?: string }) {
  const requests = chosenFirst(all, chosen);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const office = current.role === "admin";
  const decide = (r: ClassChangeRequest) => office && r.state === "pending" && <ActionForm action={classChangeAction} context={current} operation="class-change" label="Record decision">
    <input type="hidden" name="request" value={r.id} />
    <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
      <option value="approved">Approve and make the change</option><option value="rejected">Decline</option></select></label>
    <label>Reason the teacher will see (needed to decline)<input name="reason" maxLength={500} /></label>
  </ActionForm>;
  const outcome = (r: ClassChangeRequest) => `${status[r.state]}${r.decision_reason ? `: ${r.decision_reason}` : ""}`;
  return <section id="class-changes" className="panel stack" tabIndex={-1} aria-labelledby="class-changes-title">
    <h2 id="class-changes-title">Class-change requests</h2>
    <p className="meta">{office ? "Teachers ask for a class to move to another time or another approved room. Approving makes the change after the usual clash, booking and seat checks; declining leaves the class as it is."
      : "Requests you sent from a class page or the scheduling assistant. Your class stays where it is until the office approves."}</p>
    {requests.length ? <>
      <ul className="items only-phone">{requests.map(r => <li key={r.id} className="stack" aria-current={mark(r.id, chosen)}>
        <div className="row spread"><strong>{r.course} · {r.section}</strong><span className={r.state === "pending" ? "tag tag-attention" : "tag"}>{status[r.state]}</span></div>
        <p className="meta">Now {when.format(r.current_start)} · {r.room}{office ? ` · ${r.teacher}` : ""}</p>
        <p>Requested {asked(r)}</p>
        <p className="prose-text">{r.reason}</p>
        {r.decision_reason && <p className="meta">{r.decision_reason}</p>}
        {decide(r)}
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Class-change requests">
        <thead><tr><th scope="col">Class</th>{office && <th scope="col">Teacher</th>}<th scope="col">Now</th><th scope="col">Requested</th><th scope="col">Reason</th><th scope="col">Status</th>{office && <th scope="col">Decision</th>}</tr></thead>
        <tbody>{requests.map(r => <tr key={r.id} aria-current={mark(r.id, chosen)}><td>{r.course} · {r.section}</td>{office && <td>{r.teacher}</td>}<td>{when.format(r.current_start)} · {r.room}</td>
          <td>{asked(r)}</td><td>{r.reason}</td><td>{outcome(r)}</td>{office && <td>{decide(r) || "Decided"}</td>}</tr>)}</tbody>
      </table></div>
    </> : <p className="empty-state">No class-change requests waiting or decided in the last 30 days.</p>}
  </section>;
}

// AGFT-007: the exam cell decides invigilators' swap or reschedule requests; a teacher sees their own. Nothing changes until approval.
export function DutyChanges({ requests: all, current, timezone, office, chosen }: { requests: DutyChangeRequest[]; current: Scope; timezone: string; office: boolean; chosen?: string }) {
  const requests = chosenFirst(all, chosen);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const decide = (r: DutyChangeRequest) => office && r.state === "pending" && <ActionForm action={classChangeAction} context={current} operation="duty-change" label="Record duty decision">
    <input type="hidden" name="request" value={r.id} />
    <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
      <option value="approved">Approve and change the duty</option><option value="rejected">Decline</option></select></label>
    <label>Reason the teacher will see (needed to decline)<input name="reason" maxLength={500} /></label>
  </ActionForm>;
  const outcome = (r: DutyChangeRequest) => `${dutyStatus[r.state]}${r.decision_reason ? `: ${r.decision_reason}` : ""}`;
  return <section id="duty-changes" className="panel stack" tabIndex={-1} aria-labelledby="duty-changes-title">
    <h2 id="duty-changes-title">Invigilation requests</h2>
    <p className="meta">{office ? "Invigilators ask to swap a duty with another teacher or to move the sitting. Approving makes the change after the usual exam clash checks; declining leaves the duty as it is."
      : "Requests you sent from the scheduling assistant. Your duty stays as it is until the exam cell approves."}</p>
    {requests.length ? <>
      <ul className="items only-phone">{requests.map(r => <li key={r.id} className="stack" aria-current={mark(r.id, chosen)}>
        <div className="row spread"><strong>{r.title}</strong><span className={r.state === "pending" ? "tag tag-attention" : "tag"}>{dutyStatus[r.state]}</span></div>
        <p className="meta">{r.course} · {r.section} · now {when.format(r.current_start)} · {r.room}{office ? ` · ${r.teacher}` : ""}</p>
        <p>Requested: {dutyAsked(r)}</p>
        <p className="prose-text">{r.reason}</p>
        {r.decision_reason && <p className="meta">{r.decision_reason}</p>}
        {decide(r)}
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Invigilation requests">
        <thead><tr><th scope="col">Exam</th>{office && <th scope="col">Invigilator</th>}<th scope="col">Now</th><th scope="col">Requested</th><th scope="col">Reason</th><th scope="col">Status</th>{office && <th scope="col">Decision</th>}</tr></thead>
        <tbody>{requests.map(r => <tr key={r.id} aria-current={mark(r.id, chosen)}><td>{r.title} · {r.course} · {r.section}</td>{office && <td>{r.teacher}</td>}<td>{when.format(r.current_start)} · {r.room}</td>
          <td>{dutyAsked(r)}</td><td>{r.reason}</td><td>{outcome(r)}</td>{office && <td>{decide(r) || "Decided"}</td>}</tr>)}</tbody>
      </table></div>
    </> : <p className="empty-state">No invigilation requests waiting or decided in the last 30 days.</p>}
  </section>;
}

// AGHD-002: the office records each teacher's approved weekly teaching-hour limit; heads of department compare load with it.
export function TeachingLimits({ limits, current }: { limits: TeachingLimit[]; current: Scope }) {
  const shown = (r: TeachingLimit) => r.weekly_hours === null ? "Not recorded" : `${Number(r.weekly_hours)} h a week`;
  return <section id="teaching-limits" className="panel stack" aria-labelledby="teaching-limits-title">
    <h2 id="teaching-limits-title">Teaching-hour limits</h2>
    <p className="meta">The approved weekly limit for each teacher. Heads of department see scheduled class hours against it when planning workload.</p>
    {limits.length ? <>
      <ul className="items only-phone">{limits.map(r => <li key={r.account} className="row spread"><strong>{r.name}</strong><span className="tag">{shown(r)}</span></li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Teaching-hour limits">
        <thead><tr><th scope="col">Teacher</th><th scope="col">Weekly limit</th></tr></thead>
        <tbody>{limits.map(r => <tr key={r.account}><td>{r.name}</td><td>{shown(r)}</td></tr>)}</tbody>
      </table></div>
      <ActionForm action={classChangeAction} context={current} operation="teaching-limit" label="Save limit">
        <label>Teacher<select name="faculty" required defaultValue=""><option value="" disabled>Choose</option>
          {limits.map(r => <option key={r.account} value={r.account}>{r.name}</option>)}</select></label>
        <label>Weekly teaching hours<input name="hours" type="number" min={1} max={40} step={0.5} required /></label>
      </ActionForm>
    </> : <p className="empty-state">No current teachers.</p>}
  </section>;
}
