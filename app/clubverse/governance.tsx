import type { ReactNode } from "react";
import type { Scope } from "../../lib/scope";
import type { recognitionView, governanceRecord } from "../../lib/club-recognition";
import type { clubElections } from "../../lib/club-elections";
import { clubGovernanceAction } from "../actions/club-governance";
import { ActionForm } from "../forms";
import styles from "./event-operations.module.css";
import { localeDateFormat } from "../../lib/locale-format";

type Recognition=Awaited<ReturnType<typeof recognitionView>>;
function GovernanceForm({current,operation,label,values={},children}: {
  current:Scope; operation:string;label:string; values?:Record<string,string>; children?:ReactNode;
}) {
  return <ActionForm action={clubGovernanceAction} context={current} operation={operation} label={label} secondary>
    {Object.entries(values).map(([name,value])=><input key={name} type="hidden" name={name} value={value}/>)}
    {children}
  </ActionForm>;
}

export function RecognitionPolicy({current,data}:{current:Scope;data:Recognition}) {
  const office=current.role==="admin";
  return <section className="panel stack" aria-label="Club recognition requirements">
    <h2>Recognition requirements</h2>
    {data.policy ? <>
      <p className="meta">Version {data.policy.revision} · At least {data.policy.minimum_founders} founding members</p>
      <p className="prose-text">{data.policy.requirements}</p>
      <p>{data.policy.elections_allowed?"Clubs may request office approval for an election.":"Club elections are not enabled."}</p>
    </> : <p className="empty-state">No additional college requirements have been published.</p>}
    {office && <details className={styles.detail}>
      <summary>Publish a new policy version</summary>
      <GovernanceForm current={current} operation="recognition-policy" label="Publish recognition policy">
        <label>Local requirements<textarea name="requirements" required maxLength={3000} defaultValue={data.policy?.requirements}/></label>
        <label>Minimum founding members<input name="minimum" type="number" min={1} max={6} defaultValue={data.policy?.minimum_founders??1} required/></label>
        <label>Allow elections after office approval?<select name="elections" defaultValue={data.policy?.elections_allowed?"yes":"no"}>
          <option value="no">No</option><option value="yes">Yes</option>
        </select></label>
      </GovernanceForm>
    </details>}
    {!office && data.invites.some(i=>i.mine) && <section aria-label="Founding invitations">
      <h3>Founding invitations</h3>
      <ul className="items">{data.invites.filter(i=>i.mine).map(invite=><li key={invite.id} id={`item-${invite.id}`}>
        <strong>{invite.club}</strong><p>{invite.initial_officer?"Founding officer":"Founding member"} · {invite.accepted_at?"Accepted":"Waiting for your decision"}</p>
        {!invite.accepted_at && <GovernanceForm current={current} operation="accept-founder" label="Accept founding invitation" values={{proposal:invite.id}}/>}
        <GovernanceForm current={current} operation="withdraw-founder" label="Withdraw from proposal" values={{proposal:invite.id,person:current.account}}/>
      </li>)}</ul>
    </section>}
  </section>;
}

export function Founders({current,proposal,data,editable}:{current:Scope;proposal:string;data:Recognition;editable:boolean}) {
  const invited=data.invites.filter(i=>i.id===proposal);
  if (!editable && !invited.length) return null;
  return <details className={styles.detail}>
    <summary>Founding members</summary>
    <ul className="items">{invited.map(i=><li key={i.account}>
      <strong>{i.name}</strong><p>{i.initial_officer?"Founding officer":"Founding member"} · {i.accepted_at?"Accepted":"Invited"}</p>
      {editable && <GovernanceForm current={current} operation="withdraw-founder" label="Remove invitation" values={{proposal,person:i.account}}/>}
    </li>)}</ul>
    {editable && <GovernanceForm current={current} operation="invite-founder" label="Invite founding member" values={{proposal}}>
      <label>College member’s account email<input name="email" type="email" maxLength={254} required/></label>
      <label>Proposed role<select name="initial"><option value="member">Founding member</option><option value="officer">Founding officer</option></select></label>
    </GovernanceForm>}
  </details>;
}

export function ClubGovernance({current,club,timezone,record,data,lead,policyAllowsElections,people}: {
  current:Scope; club:string; timezone:string; record:Awaited<ReturnType<typeof governanceRecord>>;
  data:Awaited<ReturnType<typeof clubElections>>; lead:boolean; policyAllowsElections:boolean;
  people:{account_id:string;name:string;state:string}[];
}) {
  const office=current.role==="admin";
  const members=people.filter(p=>p.state==="active");
  const date=localeDateFormat({dateStyle:"medium",timeStyle:"short",timeZone:timezone});
  if (!record && !data.elections.length && !lead) return null;
  return <section className="panel stack" aria-label="Club governance">
    <h2>Club governance</h2>
    {record && <details className={styles.detail}>
      <summary>Recognition record</summary>
      <p>Recognized {date.format(record.approved_at)} · Reviewed by {record.reviewer}</p>
      <p>Founding lead: {record.founder}</p>
      {record.policy_revision!==null && <p>Recognition policy version {record.policy_revision}</p>}
      <p className="prose-text">{record.effective_rules}</p>
    </details>}
    {lead && <p className="meta">Officer access ends when their term expires. To change the lead, submit a handover for the office to approve.</p>}
    {data.elections.map(election=>{
      const candidates=data.candidates.filter(c=>c.election_id===election.id);
      const choices=candidates.filter(c=>c.eligible);
      return <article className="stack" key={election.id} id={`item-${election.id}`}>
        <h3>{election.title}</h3><p>{date.format(election.opens_at)} – {date.format(election.closes_at)}</p>
        <p>{election.closed_at?"Archived":election.approved_at?(election.can_vote?"Voting open":"Approved"):"Awaiting office approval"}</p>
        {!!candidates.length && <ul className="items">{candidates.map(c=><li key={c.account_id}>
          {c.name}{c.votes!==null&&` · ${c.votes} votes`}
        </li>)}</ul>}
        {election.voted && <p role="status">Your ballot was recorded.</p>}
        {!office && election.member && election.can_vote && !election.voted && choices.length>0 && <GovernanceForm current={current} operation="vote-election" label="Cast ballot"
          values={{club,election:election.id}}><label>Candidate<select name="candidate">{choices.map(c=><option key={c.account_id} value={c.account_id}>{c.name}</option>)}</select></label></GovernanceForm>}
        {office && !election.closed_at && (!election.approved_at && election.closes_at>new Date()
          ? <GovernanceForm current={current} operation="approve-election" label="Approve election" values={{club,election:election.id}}/>
          : election.closes_at<=new Date() && <GovernanceForm current={current} operation="close-election" label="Archive election" values={{club,election:election.id}}/>)}
      </article>;
    })}
    {lead && policyAllowsElections && members.length>=2 && !data.elections.some(e=>!e.closed_at) && <details className={styles.detail}>
      <summary>Propose an election</summary>
      <GovernanceForm current={current} operation="propose-election" label="Submit election to office" values={{club}}>
        <label>Election title<input name="title" required maxLength={120}/></label>
        <label>Voting opens ({timezone})<input type="datetime-local" name="opens" required/></label>
        <label>Voting closes ({timezone})<input type="datetime-local" name="closes" required/></label>
        <label>First candidate<select name="first">{members.map(p=><option key={p.account_id} value={p.account_id}>{p.name}</option>)}</select></label>
        <label>Second candidate<select name="second" defaultValue={members[1]?.account_id}>{members.map(p=><option key={p.account_id} value={p.account_id}>{p.name}</option>)}</select></label>
      </GovernanceForm>
    </details>}
    {lead && !policyAllowsElections && <p className="meta">The college has not enabled club elections.</p>}
  </section>;
}
