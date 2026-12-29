import { departmentOpenings, researchRoomChoices } from "../../lib/research-openings";
import { callDepartments, researchCalls } from "../../lib/research-calls";
import { ResearchCalls } from "./research-calls";
import { FeedSuggestions, OpportunityFeeds } from "./research-feeds";
import { feedDepartments, feedStatus, feedSuggestions, researchFeeds } from "../../lib/research-feeds";
import { ResearchOpening } from "./research-opening";
import { LeadResearchTeam } from "../careers/research-teams";
import { researchTeams } from "../../lib/research-teams";
import Link from "next/link";
import { notFound } from "next/navigation";
import { GrantApplications } from "./grants";
import { ResearchAdministration } from "./research-admin";
import { researchReferenceAction } from "../actions/research-references";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { developmentPlans, developmentRecords, nominationChoices, researchPortfolio, researchProjects, teachingDepartments, trainingCoordination } from "../../lib/faculty-records";
import { PortfolioMatrix } from "../experience/research-charts";
import { HubSummary, PortfolioCards } from "../experience/campus3-charts";
import { trainingAction } from "../actions/training";

const devState = { submitted: "Awaiting verification", verified: "Verified", returned: "Returned" };
const projectState = { proposed: "Awaiting approval", approved: "Approved", returned: "Returned", completed: "Completed" };

export const metadata = { title: "Development and research" };

export default async function Growth({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["faculty", "hod", "principal", "admin"].includes(current.role)) notFound();
  const [records, projects, departments, plans, calls, headed] = await Promise.all([developmentRecords(current), researchProjects(current), teachingDepartments(current),
    developmentPlans(current), researchCalls(current), callDepartments(current)]);
  const [nominees, trainings, portfolio] = await Promise.all([nominationChoices(current), trainingCoordination(current), researchPortfolio(current)]);
  const [feeds, feedChoices, suggestions] = await Promise.all([researchFeeds(current), feedDepartments(current), feedSuggestions(current)]);
  const headedDepartments = [...new Map(nominees.map(n => [n.department_id, n.department]))];
  const open = plans.filter(p => p.state === "planned");
  const query = workspaceQuery(current);
  const verifiedHours = records.filter(r => r.state === "verified").reduce((n, r) => n + r.hours, 0);
  const researchRooms = await researchRoomChoices(current);
  const openings = new Map((await departmentOpenings(current,projects.map(p=>p.id))).map(row=>[row.project_id,row]));
  const teams = new Map((await researchTeams(current,1,projects.map(project=>project.id))).map(team=>[team.project_id,team]));
  return <Chrome user={user} current={current} section="/growth">
    <PageHeader title="Development and research" parent={{ href: `/?${query}`, label: "Today" }}
      context={current.role === "admin" ? "Funding calls and grant applications approved inside the college. Record each funder's decision here."
        : current.role === "principal" ? "Approved research projects that departments have disclosed to the institution."
        : "Professional development records verified by the department head, and departmental research projects with milestones."} />
    {!["principal", "admin"].includes(current.role) && <nav className="section-jumps" aria-label="Faculty collaboration">
      <Link href={`/collaboration?${query}`}>Shared work</Link>
      <Link href={`/communities?${query}`}>Faculty communities</Link>
    </nav>}
    {current.role !== "hod" && <p><Link href={`/ventures?${query}`}>{current.role === "principal" ? "Incubation cell and invention disclosures" : current.role === "admin" ? "Incubation cell" : "Startup ideas, incubation and invention disclosures"}</Link></p>}
    {!["principal", "admin"].includes(current.role) && <section className="panel stack" aria-labelledby="dev-title">
      <h2 id="dev-title">Professional development</h2>
      <p className="meta">{current.role === "hod" ? "Records from teachers in your departments." : "Your records."} Verified hours: {verifiedHours}</p>
      {current.role === "faculty" && departments.length > 0 && <details><summary>Record an activity</summary>
        <ActionForm action={planningAction} context={current} operation="dev-add" label="Send for verification">
          <label>Department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <label>Activity<input name="title" required maxLength={160} /></label>
          <label>Completed on<input name="completed" type="date" required /></label>
          <label>Hours<input name="hours" type="number" min={0.5} max={500} step={0.5} required /></label>
          <label>Evidence<input name="evidence" required maxLength={1000} /></label>
          {open.length > 0 && <label>From your plan (optional)<select name="plan" defaultValue=""><option value="">Not planned</option>
            {open.map(p => <option key={p.id} value={p.id}>{p.title} · by {p.target_on}</option>)}</select></label>}
        </ActionForm></details>}
      {current.role === "hod" && <section className="stack" aria-labelledby="training-title">
        <h3 id="training-title">Training coordination</h3>
        <p className="meta">Nominate teachers for a workshop, course or certification. Each nominee sees it in their plans, records it with evidence when done, and you verify the record below.</p>
        {trainings.length ? <>
          <ul className="items only-phone">{trainings.map(t => <li key={`${t.department}|${t.title}`} className="stack"><strong>{t.title}</strong>
            <span className="meta">{t.department} · by {t.target_on} · {t.nominated} nominated · {t.planned} not yet done · {t.awaiting} awaiting your verification · {t.verified} verified{t.returned > 0 && ` · ${t.returned} returned`}{t.dropped > 0 && ` · ${t.dropped} dropped`}</span></li>)}</ul>
          <div className="table-scroll only-laptop"><table aria-label="Nominated training">
            <thead><tr><th scope="col">Training</th><th scope="col">Department</th><th scope="col">By</th><th scope="col">Nominated</th><th scope="col">Not yet done</th>
              <th scope="col">Awaiting verification</th><th scope="col">Verified</th><th scope="col">Returned</th><th scope="col">Dropped</th></tr></thead>
            <tbody>{trainings.map(t => <tr key={`${t.department}|${t.title}`}><th scope="row">{t.title}</th><td>{t.department}</td><td>{t.target_on}</td><td>{t.nominated}</td>
              <td>{t.planned}</td><td>{t.awaiting}</td><td>{t.verified}</td><td>{t.returned}</td><td>{t.dropped}</td></tr>)}</tbody>
          </table></div></> : <p className="empty-state">No nominations yet.</p>}
        {headedDepartments.map(([id, name]) => <details key={id}><summary>Nominate teachers in {name}</summary>
          <ActionForm action={trainingAction} context={current} label="Send nominations">
            <input type="hidden" name="department" value={id} />
            <label>Training activity<input name="title" required maxLength={160} /></label>
            <label>Complete by<input name="target" type="date" required /></label>
            <label>Time to set aside (h)<input name="hours" type="number" min={0.5} max={500} step={0.5} required /></label>
            <fieldset><legend>Teachers</legend>{nominees.filter(n => n.department_id === id).map(n =>
              <label key={n.id}><input type="checkbox" name="faculty" value={n.id} /> {n.name}</label>)}</fieldset>
          </ActionForm></details>)}
      </section>}
      {current.role !== "admin" && <>
        <h3>Plans</h3>
        {plans.length ? <ul className="items">{plans.map(p => <li key={p.id} className="row spread">
          <span>{current.role === "hod" && <strong>{p.faculty} · </strong>}{p.title} <span className="meta">· by {p.target_on} · {p.hours} h · {p.department}{p.nominated_by && ` · nominated by ${p.nominated_by}`}</span></span>
          <span className="row"><span className={p.state === "planned" ? "tag tag-attention" : "tag"}>{{ planned: "Planned", done: "Done", dropped: "Dropped" }[p.state]}</span>
            {current.role === "faculty" && p.state === "planned" && <ActionForm action={planningAction} context={current} operation="dev-plan-drop" label={`Drop the plan ${p.title}`} secondary>
              <input type="hidden" name="plan" value={p.id} /></ActionForm>}</span>
        </li>)}</ul> : <p>{current.role === "hod" ? "No development plans in your departments yet." : "No plans yet."}</p>}
        {current.role === "faculty" && departments.length > 0 && <details><summary>Plan an activity</summary>
          <ActionForm action={planningAction} context={current} operation="dev-plan" label="Add to my plan">
            <label>For which department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
            <label>What you plan to do<input name="title" required maxLength={160} /></label>
            <label>By when<input name="target" type="date" required /></label>
            <label>Time to set aside (h)<input name="hours" type="number" min={0.5} max={500} step={0.5} required /></label>
          </ActionForm></details>}
      </>}
      {records.length ? <ul className="items nx-timeline">{records.map(r => <li key={r.id} id={`item-${r.id}`}><article aria-label={r.title} className="stack">
        <div className="row spread"><h3>{r.title}</h3><span className={r.state === "submitted" ? "tag tag-attention" : "tag"}>{devState[r.state]}</span></div>
        <p className="meta">{r.faculty} · {r.department} · {r.completed_on} · {r.hours} h · {r.evidence}{r.decision_reason && ` · ${r.decision_reason}`}</p>
        {current.role === "hod" && r.state === "submitted" && <ActionForm action={planningAction} context={current} operation="dev-decide" label="Record verification">
          <input type="hidden" name="record" value={r.id} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option><option value="verify">Verify</option><option value="return">Return</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No development records.</p>}
    </section>}
    {current.role !== "admin" && <section className="panel stack" aria-labelledby="research-title">
      <h2 id="research-title">Research projects</h2>
      <p className="meta"><Link href={`/publications?${query}`}>Search and cite the department publication library</Link></p>
      {(current.role === "principal" || current.role === "hod") && <PortfolioMatrix counts={portfolio}
        title={current.role === "principal" ? "Projects disclosed to the institution, by department and status" : "Projects in your departments, by status"}
        states={(current.role === "principal" ? ["approved", "completed"] as const : ["proposed", "approved", "returned", "completed"] as const)
          .map(key => ({ key, label: projectState[key] }))} />}
      {(current.role === "principal" || current.role === "hod") && (() => {
        // Rows 107 and 361: the research hub in figures, then one card per project, from the same projects listed below.
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
        const milestones = projects.flatMap(p => p.state === "approved" || p.state === "completed" ? p.milestones : []);
        const done = milestones.filter(m => m.done_at).length, late = milestones.filter(m => !m.done_at && m.due_on < today).length;
        return <>
          <HubSummary title="Research hub at a glance" bar={{ done, total: milestones.length, label: "Milestones done on approved and completed projects" }} figures={[
            { label: "Projects", value: projects.length },
            { label: "Awaiting approval", value: projects.filter(p => p.state === "proposed").length, tone: "attention" },
            { label: "Approved", value: projects.filter(p => p.state === "approved").length },
            { label: "Completed", value: projects.filter(p => p.state === "completed").length },
            { label: "Milestones past due", value: late, tone: "attention" },
            { label: "References", value: projects.reduce((n, p) => n + p.references.length, 0) }]} />
          <PortfolioCards title="Project portfolio" today={today} states={projectState}
            projects={projects.map(p => ({ id: p.id, title: p.title, department: p.department, lead: p.lead, state: p.state, references: p.references.length, milestones: p.milestones }))} />
        </>;
      })()}
      {current.role === "faculty" && departments.length > 0 && <details><summary>Propose a project</summary>
        <ActionForm action={planningAction} context={current} operation="research-propose" label="Send proposal">
          <label>Department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <label>Title<input name="title" required maxLength={200} /></label>
          <label>Summary<textarea name="summary" required maxLength={2000} /></label>
        </ActionForm></details>}
      {projects.length ? <ul className="items">{projects.map(p => <li key={p.id} id={`item-${p.id}`}><article aria-label={p.title} className="stack">
        <div className="row spread"><h3>{p.title}</h3><span className={p.state === "proposed" ? "tag tag-attention" : "tag"}>{projectState[p.state]}</span></div>
        <p className="meta">{p.department} · Lead {p.lead}{p.disclosure === "institution" && " · Disclosed to the institution"}{p.decision_reason && ` · ${p.decision_reason}`}</p>
        {current.role !== "principal" && <p>{p.summary}</p>}
        {(p.state === "approved" || p.state === "completed") && (current.role === "hod" || p.lead_id === current.account) &&
          <p><Link href={`/research/${p.id}?${query}`}>Open the project workspace for {p.title}</Link></p>}
        {current.role === "faculty" && p.lead_id === current.account && <LeadResearchTeam actor={current} project={p.id} team={teams.get(p.id)} approved={p.state==="approved"}/>}
        {p.milestones.length > 0 && <ul className="items nx-timeline">{p.milestones.map(m => <li key={m.id}>
          <p>{m.title} · due {m.due_on} · {m.done_at ? `done — ${m.evidence}` : "open"}</p>
          {p.lead_id === current.account && !m.done_at && p.state === "approved" && <ActionForm action={planningAction} context={current} operation="research-done" label="Mark milestone done" secondary>
            <input type="hidden" name="milestone" value={m.id} /><label>Evidence<input name="evidence" required maxLength={1000} /></label></ActionForm>}
        </li>)}</ul>}
        {(p.references.length > 0 || (p.lead_id === current.account && p.state !== "returned")) && <section className="stack" aria-label={`References for ${p.title}`}>
          <h4>References</h4>
          {p.references.length ? <ul className="items">{p.references.map(r => <li key={r.id} className="row spread">
            <span style={{ overflowWrap: "anywhere" }}>{r.citation}{r.link && <> · <a href={r.link} rel="noreferrer noopener" target="_blank">{r.link}</a></>}</span>
            {p.lead_id === current.account && <ActionForm action={researchReferenceAction} context={current} operation="remove" label="Remove reference" secondary>
              <input type="hidden" name="reference" value={r.id} /></ActionForm>}
          </li>)}</ul> : <p className="meta">No references yet.</p>}
          {p.lead_id === current.account && p.state !== "returned" && <details><summary>Add a reference</summary>
            <ActionForm action={researchReferenceAction} context={current} operation="add" label="Add reference">
              <input type="hidden" name="project" value={p.id} />
              <label>Citation<input name="citation" required maxLength={500} /></label>
              <label>Web address (optional)<input name="link" type="url" maxLength={500} placeholder="https://" /></label></ActionForm></details>}
        </section>}
        {p.lead_id === current.account && p.state === "approved" && <details><summary>Add a milestone</summary>
          <ActionForm action={planningAction} context={current} operation="research-milestone" label="Add milestone">
            <input type="hidden" name="project" value={p.id} />
            <label>Milestone<input name="title" required maxLength={160} /></label><label>Due<input name="due" type="date" required /></label></ActionForm></details>}
        {current.role === "hod" && (p.state === "approved" || openings.has(p.id)) &&
          <ResearchOpening actor={current} project={p.id} approved={p.state === "approved"} opening={openings.get(p.id)} rooms={researchRooms} />}
        {current.role === "hod" && p.state === "proposed" && <ActionForm action={planningAction} context={current} operation="research-decide" label="Record project decision">
          <input type="hidden" name="project" value={p.id} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option><option value="approve">Approve</option><option value="return">Return</option></select></label>
          <label>Disclosure<select name="disclosure" defaultValue="department"><option value="department">Department only</option><option value="institution">Disclose to the institution</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No research projects.</p>}
    </section>}
    {!["principal", "admin"].includes(current.role) && <ResearchCalls current={current} calls={calls} departments={headed}
      projects={projects.filter(p => p.lead_id === current.account && (p.state === "proposed" || p.state === "approved"))} />}
    {current.role === "hod" && <FeedSuggestions current={current} suggestions={suggestions} />}
    {(current.role === "hod" || current.role === "admin") && <OpportunityFeeds current={current} feeds={feeds} departments={feedChoices} status={feedStatus(current.institution)} />}
    <GrantApplications actor={current} departments={departments} />
    <ResearchAdministration actor={current} />
  </Chrome>;
}
