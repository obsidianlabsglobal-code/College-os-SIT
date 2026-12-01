import { ActionForm } from "../forms";
import { researchCallAction } from "../actions/research-calls";
import { callKinds, type ResearchCall } from "../../lib/research-calls";
import type { Scope } from "../../lib/scope";
import { viewerLocale } from "../../lib/locale-format";

// FC-021: research opportunities posted by the department head; teachers note that they plan to apply.
export function ResearchCalls({ current, calls, departments, projects }: { current: Scope; calls: ResearchCall[];
  departments: { id: string; name: string }[]; projects: { id: string; title: string }[] }) {
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" });
  return <section className="panel stack" aria-labelledby="calls-title">
    <h2 id="calls-title">Research opportunities</h2>
    <p className="meta">{current.role === "hod" ? "Funding calls, conferences and collaborations you share with teachers in your departments. You see who plans to apply."
      : "Open opportunities shared by the head of a department you teach in. Only your department head sees that you plan to apply."}</p>
    {current.role === "hod" && departments.length > 0 && <details><summary>Share an opportunity</summary>
      <ActionForm action={researchCallAction} context={current} operation="post" label="Share opportunity">
        <label>Department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Type<select name="kind" required defaultValue="funding">{Object.entries(callKinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Offered by<input name="sponsor" required maxLength={160} /></label>
        <label>Summary<textarea name="summary" required maxLength={1200} /></label>
        <label>Closing date<input type="date" name="deadline" required /></label>
      </ActionForm></details>}
    {calls.length ? <ul className="items">{calls.map(c => <li key={c.id}><article aria-label={c.title} className="stack">
      <div className="row spread"><h3>{c.title}</h3>
        <span className={c.open ? "tag" : "tag tag-attention"}>{callKinds[c.kind]} · {c.withdrawn ? "Withdrawn" : c.open ? `Closes ${when.format(new Date(c.deadline))}` : "Closed"}</span></div>
      <p className="meta">{c.sponsor} · {c.department}</p>
      <p>{c.summary}</p>
      {c.source_link && <p className="meta" style={{ overflowWrap: "anywhere" }}>Original notice: <a href={c.source_link} rel="noopener noreferrer nofollow" target="_blank">{c.source_link}</a></p>}
      {current.role === "hod" && <p className="meta">{c.interested.length ? `Plan to apply: ${c.interested.map(x => x.project ? `${x.name} (${x.project})` : x.name).join(", ")}` : "No one has noted a plan to apply yet."}</p>}
      {current.role === "hod" && !c.withdrawn && <ActionForm action={researchCallAction} context={current} operation="withdraw" label="Withdraw opportunity" secondary>
        <input type="hidden" name="call" value={c.id} /></ActionForm>}
      {current.role === "faculty" && (c.mine
        ? <><p className="meta">You plan to apply{c.my_project && ` with ${c.my_project}`}.</p>
          <ActionForm action={researchCallAction} context={current} operation="uninterest" label="I no longer plan to apply" secondary><input type="hidden" name="call" value={c.id} /></ActionForm></>
        : <ActionForm action={researchCallAction} context={current} operation="interest" label="I plan to apply">
          <input type="hidden" name="call" value={c.id} />
          {projects.length > 0 && <label>Your project (optional)<select name="project" defaultValue=""><option value="">None</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>}
        </ActionForm>)}
    </article></li>)}</ul> : <p>{current.role === "hod" ? "No opportunities shared yet." : "No open opportunities in your departments."}</p>}
  </section>;
}
