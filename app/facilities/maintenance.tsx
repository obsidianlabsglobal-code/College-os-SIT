import { ActionForm } from "../forms";
import { leadershipAction } from "../actions/leadership";
import type { Maintenance } from "../../lib/equipment-maintenance";
import type { Scope } from "../../lib/scope";

const outcome: Record<string, string> = { serviced: "Serviced", needs_repair: "Needs repair", retired: "Retired" };
const next = (m: Maintenance) => !m.due_on ? "Not scheduled" : m.overdue ? `Overdue since ${m.due_on}` : `Due ${m.due_on}`;
const last = (m: Maintenance) => m.last_outcome ? `${outcome[m.last_outcome]} on ${m.last_done_on}` : "No service recorded";

/** DH-019: maintenance schedule for the office (who also schedules and records services) and department heads (read only). */
export function MaintenanceSchedule({ rows, current }: { rows: Maintenance[]; current: Scope }) {
  if (!rows.length) return null;
  const open = rows.filter(m => m.service_id);
  return <section className="panel stack" aria-labelledby="maintenance-title">
    <h2 id="maintenance-title">Equipment maintenance</h2>
    <p className="meta">The next scheduled service for each item and the result of the last one.</p>
    <ul className="items only-phone">{rows.map(m => <li key={m.id} className="stack">
      <strong>{m.name}</strong><span className="meta">{m.location}{m.task ? ` · ${m.task}` : ""} · Last: {last(m)}</span>
      <span className={m.overdue ? "tag tag-attention" : "tag"}>{next(m)}</span>
    </li>)}</ul>
    <div className="table-scroll only-laptop"><table aria-label="Equipment maintenance schedule">
      <thead><tr><th scope="col">Equipment</th><th scope="col">Location</th><th scope="col">Next service</th><th scope="col">When</th><th scope="col">Last service</th></tr></thead>
      <tbody>{rows.map(m => <tr key={m.id}><th scope="row">{m.name}</th><td>{m.location}</td><td>{m.task ?? "—"}</td>
        <td><span className={m.overdue ? "tag tag-attention" : "tag"}>{next(m)}</span></td><td>{last(m)}</td></tr>)}</tbody>
    </table></div>
    {current.role === "admin" && <>
      {rows.some(m => !m.service_id) && <details><summary className="touch">Schedule a service</summary>
        <ActionForm action={leadershipAction} context={current} operation="maintenance-schedule" label="Schedule service">
          <label>Equipment<select name="item" required>{rows.filter(m => !m.service_id).map(m => <option key={m.id} value={m.id}>{m.name} · {m.location}</option>)}</select></label>
          <label>Work to do<input name="task" required maxLength={200} /></label>
          <label>Service due<input name="due" type="date" required /></label>
        </ActionForm></details>}
      {open.length > 0 && <details><summary className="touch">Record a completed service</summary>
        <ActionForm action={leadershipAction} context={current} operation="maintenance-complete" label="Record service">
          <label>Service<select name="service" required>{open.map(m => <option key={m.service_id} value={m.service_id!}>{m.name} · {m.task}</option>)}</select></label>
          <label>Result<select name="outcome" defaultValue="serviced"><option value="serviced">Serviced</option><option value="needs_repair">Needs repair</option><option value="retired">Retired</option></select></label>
          <label>Note<input name="note" maxLength={500} /></label>
        </ActionForm></details>}
    </>}
  </section>;
}
