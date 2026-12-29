import Link from "next/link";
import { researchInviteInbox, researchInviteOptions, researchTeams, type ResearchTeam } from "../../lib/research-teams";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { ActionForm } from "../forms";
import { researchTeamAction } from "../actions/research-teams";

function TeamAction({actor,project,operation,label}: {actor:Scope;project:string;operation:string;label:string}) {
  return <ActionForm action={researchTeamAction} context={actor} operation={operation} label={label}>
    <input type="hidden" name="project" value={project}/>
  </ActionForm>;
}

function TeamDetails({team}: {team:ResearchTeam}) {
  return <>
    <p>{team.size} of {team.capacity} places filled{team.closed ? " · Closed to new members" : ""}</p>
    {team.members.length>0 && <ul className="items" aria-label="Team members">{team.members.map((name,index)=><li key={index}>{name}</li>)}</ul>}
  </>;
}

export async function LeadResearchTeam({actor,project,team,approved}: {actor:Scope;project:string;team?:ResearchTeam;approved:boolean}) {
  if (!approved && !team) return null;
  const candidates = team && !team.closed ? await researchInviteOptions(actor,project) : [];
  return <details><summary>{team ? "Research team" : "Create an opt-in research team"}</summary>
    {team ? <>
      <h4>{team.title}</h4><TeamDetails team={team}/>
      {candidates.length > 0 && <ActionForm action={researchTeamAction} context={actor} operation="invite" label="Send team invitation">
        <input type="hidden" name="project" value={project} />
        <label>Student who opted in<select name="student" required defaultValue="">
          <option value="" disabled>Choose a student</option>
          {candidates.map(student => <option key={student.id} value={student.id}>{student.name}</option>)}
        </select></label>
      </ActionForm>}
      {!team.closed && <TeamAction actor={actor} project={project} operation="close" label="Close joining"/>}
    </> : <ActionForm action={researchTeamAction} context={actor} operation="create" label="Create research team">
      <input type="hidden" name="project" value={project}/>
      <label>Team name<input name="title" maxLength={120} required/></label>
      <label>Number of places<input name="capacity" type="number" min={2} max={20} required/></label>
    </ActionForm>}
  </details>;
}

export async function StudentResearchTeams({actor,selected}: {actor:Scope;selected?:string}) {
  const page=selected===undefined ? 1 : /^(?:[1-9]\d{0,3}|10000)$/.test(selected) ? Number(selected) : 0;
  const [teams,inbox]=await Promise.all([researchTeams(actor,page),researchInviteInbox(actor)]);
  const url=(number:number)=>`/careers?${workspaceQuery(actor)}&teamPage=${number}#research-teams`;
  return <section className="panel stack" aria-labelledby="research-teams">
    <h2 id="research-teams">Research teams</h2>
    {inbox && <div className="stack">
      <h3>Team invitations</h3>
      <p className="meta">Opt in to let research leads in your departments invite you. They see your name while you’re opted in. You choose whether to join.</p>
      <ActionForm action={researchTeamAction} context={actor} operation={inbox.enabled ? "disable-invites" : "enable-invites"}
        label={inbox.enabled ? "Stop receiving team invitations" : "Allow team invitations"} secondary />
      {inbox.invitations.length ? <ul className="items">{inbox.invitations.map(invitation => <li className="stack" key={invitation.project}>
        <h4>{invitation.title}</h4><p className="meta">Invited by {invitation.lead}</p>
        <div className="row"><TeamAction actor={actor} project={invitation.project} operation="accept" label="Accept invitation" />
          <TeamAction actor={actor} project={invitation.project} operation="decline" label="Decline invitation" /></div>
      </li>)}</ul> : <p className="empty-state">No pending team invitations.</p>}
    </div>}
    {teams.length ? <ul className="items">{teams.slice(0,12).map(team=><li key={team.project_id} id={`item-${team.project_id}`}>
      <h3>{team.title}</h3><TeamDetails team={team}/>
      {team.joined && <p><Link href={`/research/${team.project_id}?${workspaceQuery(actor)}`}>Open the project workspace for {team.title}</Link></p>}
      {team.joined ? <TeamAction actor={actor} project={team.project_id} operation="leave" label="Leave team"/>
        : !team.closed && team.size<team.capacity && <TeamAction actor={actor} project={team.project_id} operation="join" label="Join team"/>}
    </li>)}</ul> : <p>{page===1 ? "No research teams are available yet." : "No research teams on this page."}</p>}
    {(page!==1||teams.length>12) && <nav aria-label="Research team pages" className="row">
      {page!==1 && <Link href={url(teams.length&&page>1?page-1:1)}>{teams.length&&page>1?"Previous teams":"First teams page"}</Link>}
      {teams.length>12 && page<10000 && <Link href={url(page+1)}>Next teams</Link>}
    </nav>}
  </section>;
}
