import type { ReactNode } from "react";
import { ActionForm } from "../forms";
import { clubProjectAction } from "../actions/club-projects";
import type { Scope } from "../../lib/scope";
import type { clubProjects } from "../../lib/club-projects";
import styles from "./event-operations.module.css";
import { MilestoneGantt } from "../experience/design-charts";
import { CollaborationGraph,MilestoneBoard } from "../experience/club-charts";

type Data=Awaited<ReturnType<typeof clubProjects>>;
const kindLabels:Record<string,string>={project:"Club project",research:"Private research circle",temporary:"Temporary team"};
export function ClubProjects({current,club,clubName,category,officer,data,partners}:{
  current:Scope; club:string; clubName:string; category:string; officer:boolean;data:Data;partners:{id:string;name:string}[];
}) {
  const form=(operation:string,label:string,children:ReactNode,fields:Record<string,string>={})=>
    <ActionForm action={clubProjectAction} context={current} operation={operation} label={label} secondary>
      <input type="hidden" name="club" value={club}/>
      {Object.entries(fields).map(([name,value])=><input key={name} type="hidden" name={name} value={value}/>)}
      {children}
    </ActionForm>;
  if (!officer && !data.projects.length && !data.offers.length) return null;
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(new Date());
  const projectNames=new Map(data.projects.map(p=>[p.id,p.title]));
  const board=data.milestones.filter(m=>projectNames.has(m.project_id)).map(m=>({id:m.id,title:m.title,projectId:m.project_id,
    project:projectNames.get(m.project_id)!,due:String(m.due_on).slice(0,10),done:m.done}));
  // One line per partner club, counting the projects whose collaboration was accepted.
  const shared=new Map<string,{id:string;name:string;projects:number}>();
  for (const offer of data.offers) if (offer.decision==="accepted") {
    const entry=shared.get(offer.peer_id)??{id:offer.peer_id,name:offer.peer,projects:0};
    entry.projects+=1; shared.set(offer.peer_id,entry);
  }
  return <section className="panel stack" aria-label="Club projects and teams">
    <h2>Projects and teams</h2>
    <MilestoneBoard items={board} today={today}/>
    {officer && <CollaborationGraph club={clubName} partners={[...shared.values()]}/>}
    {data.offers.length>0 && <details className={styles.detail}>
      <summary>Collaboration offers</summary>
      {data.offers.map(offer=><article key={`${offer.project_id}:${offer.partner}`} className="stack">
        <h3>{offer.title} · {offer.peer}</h3><p>{offer.responsibility}</p>
        <p>{offer.decision==="accepted"?"Accepted":offer.decision==="declined"?"Declined":"Awaiting a decision"}</p>
        {offer.incoming && !offer.decision && form("project-offer-decision","Record collaboration decision",
          <label>Decision<select name="decision"><option value="accepted">Accept shared duties</option><option value="declined">Decline</option></select></label>,
          {project:offer.project_id})}
      </article>)}
    </details>}
    {data.projects.map(project=>{
      const fields={project:project.id};
      return <article key={project.id} id={`project-${project.id}`} className={`stack ${styles.detail}`}>
        <h3>{project.title}</h3><p>{kindLabels[project.kind]} · {project.open?"Active":project.archived?"Archived":"Ended, read-only"}</p>
        <p>{project.purpose}</p>{project.ends_on&&<p>Team ends on {project.ends_on}</p>}
        <MilestoneGantt title="Milestones over time" today={today} items={data.milestones.filter(m=>m.project_id===project.id)
          .map(m=>({id:m.id,title:m.title,due:String(m.due_on).slice(0,10),done:m.done,overdue:!m.done&&String(m.due_on).slice(0,10)<today}))}/>
        <details><summary>Project team and milestones</summary>
          <ul className="items">{data.people.filter(p=>p.project_id===project.id).map(person=><li key={person.account_id}>
            <strong>{person.name}</strong>
            {project.manager && project.open && person.ours && person.account_id!==current.account &&
              form("project-member-end","Remove team access",null,{...fields,person:person.account_id})}
          </li>)}</ul>
          {project.manager && project.open && form("project-member","Add a member of this club",
            <label>Member’s account email<input name="email" type="email" required maxLength={254}/></label>,fields)}
          <ul className="items">{data.milestones.filter(m=>m.project_id===project.id).map(m=><li key={m.id}>
            {m.title} · Due {m.due_on} · {m.done?"Reviewed":"Open"}
            {!m.done && project.manager && project.origin && project.open &&
              form("project-milestone-done","Mark milestone reviewed",null,{...fields,id:m.id})}
          </li>)}</ul>
          {project.manager && project.origin && project.open && form("project-milestone","Add milestone",<>
            <label>Milestone<input name="title" required maxLength={120}/></label>
            <label>Due date<input name="due" type="date" required/></label>
          </>,fields)}
        </details>
        {project.kind==="research" && <details><summary>Private manuscript review</summary>
          <p className="meta">A manuscript and its review are visible only to its author and the assigned faculty reviewer.</p>
          {data.submissions.filter(s=>s.project_id===project.id).map(submission=><article className="stack" key={submission.id}>
            <h4>{submission.title} · {submission.author}</h4><p className="prose-text">{submission.manuscript}</p>
            {submission.review?<p>Faculty review: {submission.review}</p>:<p>Awaiting review</p>}
            {!submission.review && !submission.mine && project.reviewer && project.open &&
              form("research-review","Publish private review",<label>Review<textarea name="review" required maxLength={2500}/></label>,{...fields,id:submission.id})}
          </article>)}
          {project.open && project.participant && !project.reviewer && form("research-submit","Submit manuscript for private review",<>
            <label>Manuscript title<input name="title" required maxLength={120}/></label>
            <label>Manuscript text<textarea name="manuscript" required maxLength={18000}/></label>
          </>,fields)}
        </details>}
        {project.kind!=="research" && project.manager && project.origin && project.open && !!partners.length && <details>
          <summary>Invite another club to collaborate</summary>
          {form("project-offer","Offer collaboration",<>
            <label>Partner club<select name="partner">{partners.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label>Shared duties<textarea name="responsibility" required maxLength={1000}/></label>
          </>,fields)}
        </details>}
        {project.manager && project.origin && !project.archived && form("project-archive","Archive project",null,fields)}
      </article>;
    })}
    {officer && <details className={styles.detail}>
      <summary>Start a club project</summary>
      {form("project-create","Create project workspace",<>
        <label>Workspace type<select name="kind"><option value="project">Club project</option><option value="temporary">Temporary team</option>
          {category==="academic" && current.role==="faculty" && <option value="research">Private research circle</option>}
        </select></label>
        <label>Project title<input name="title" required maxLength={120}/></label>
        <label>Purpose<textarea name="purpose" required maxLength={1200}/></label>
        <label>End date (required for temporary teams)<input name="ends" type="date"/></label>
      </>)}
    </details>}
  </section>;
}
