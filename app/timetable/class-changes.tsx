import { ActionForm } from "../forms";
import { classChangeAction } from "../actions/class-changes";
import type { ClassChangeRequest } from "../../lib/class-change-requests";
import type { TeachingLimit } from "../../lib/teaching-limits";
import type { Scope } from "../../lib/scope";
import { viewerLocale } from "../../lib/locale-format";

const status = { pending: "Waiting for the office", approved: "Approved, class moved", rejected: "Not approved" } as const;

// AGFT-007: the office decides teachers' class-change requests; a teacher sees their own. Nothing moves until approval.
export function ClassChanges({ requests, current, timezone }: { requests: ClassChangeRequest[]; current: Scope; timezone: string }) {
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const wall = (value: string) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(`${value}:00Z`));
  const clock = (value: string) => new Intl.DateTimeFormat(viewerLocale(), { timeStyle: "short", timeZone: "UTC" }).format(new Date(`${value}:00Z`));
  const office = current.role === "admin";
  const decide = (r: ClassChangeRequest) => office && r.state === "pending" && <ActionForm action={classChangeAction} context={current} operation="class-change" label="Record decision">
    <input type="hidden" name="request" value={r.id} />
    <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
      <option value="approved">Approve and move the class</option><option value="rejected">Decline</option></select></label>
    <label>Reason the teacher will see (needed to decline)<input name="reason" maxLength={500} /></label>
  </ActionForm>;
  const outcome = (r: ClassChangeRequest) => `${status[r.state]}${r.decision_reason ? `: ${r.decision_reason}` : ""}`;
  return <section id="class-changes" className="panel stack" tabIndex={-1} aria-labelledby="class-changes-title">
    <h2 id="class-changes-title">Class-change requests</h2>
    <p className="meta">{office ? "Teachers ask for a class to move to another time. Approving moves the class after the usual clash and booking checks; declining leaves it where it is."
      : "Requests you sent from the scheduling assistant. Your class stays where it is until the office approves."}</p>
    {requests.length ? <>
      <ul className="items only-phone">{requests.map(r => <li key={r.id} className="stack">
        <div className="row spread"><strong>{r.course} · {r.section}</strong><span className={r.state === "pending" ? "tag tag-attention" : "tag"}>{status[r.state]}</span></div>
        <p className="meta">Now {when.format(r.current_start)} · {r.room}{office ? ` · ${r.teacher}` : ""}</p>
        <p>Requested {wall(r.requested_start)} to {clock(r.requested_end)}</p>
        <p className="prose-text">{r.reason}</p>
        {r.decision_reason && <p className="meta">{r.decision_reason}</p>}
        {decide(r)}
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Class-change requests">
        <thead><tr><th scope="col">Class</th>{office && <th scope="col">Teacher</th>}<th scope="col">Now</th><th scope="col">Requested</th><th scope="col">Reason</th><th scope="col">Status</th>{office && <th scope="col">Decision</th>}</tr></thead>
        <tbody>{requests.map(r => <tr key={r.id}><td>{r.course} · {r.section}</td>{office && <td>{r.teacher}</td>}<td>{when.format(r.current_start)} · {r.room}</td>
          <td>{wall(r.requested_start)} to {clock(r.requested_end)}</td><td>{r.reason}</td><td>{outcome(r)}</td>{office && <td>{decide(r) || "Decided"}</td>}</tr>)}</tbody>
      </table></div>
    </> : <p>No class-change requests waiting or decided in the last 30 days.</p>}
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
    </> : <p>No current teachers.</p>}
  </section>;
}
