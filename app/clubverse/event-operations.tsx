import type { ReactNode } from "react";
import type { Scope } from "../../lib/scope";
import { clubEventAction } from "../actions/club-events";
import { ActionForm } from "../forms";
import type { eventOperations } from "../../lib/club-event-operations";
import styles from "./event-operations.module.css";
import { viewerLocale } from "../../lib/locale-format";

type Data=Awaited<ReturnType<typeof eventOperations>>;
export function ClubEventOperations({current,club,event,state,timezone,officer,people,data}:{
  current:Scope; club:string; event:string; state:string; timezone:string; officer:boolean;
  people:{ account_id:string;name:string;state:string }[]; data:Data;
}) {
  const office=current.role==="admin", finished=["completed","cancelled"].includes(state);
  const shifts=data.shifts.get(event)??[], outcome=data.outcomes.get(event), materials=data.materials.get(event)??[];
  const members=people.filter(p=>p.state==="active");
  const date=new Intl.DateTimeFormat(viewerLocale(),{dateStyle:"medium",timeStyle:"short",timeZone:timezone});
  const statuses: Record<string,string>={approved:"Approved",declined:"Changes requested"};
  function form(operation:string,label:string,children:ReactNode,id?:string) {
    return <ActionForm action={clubEventAction} context={current} operation={operation} label={label} secondary>
      <input type="hidden" name="club" value={club}/><input type="hidden" name="event" value={event}/>
      {id && <input type="hidden" name="id" value={id}/>}
      {children}
    </ActionForm>;
  }
  return <>
    {(shifts.length>0 || (officer && !finished && members.length>0)) && <details className={styles.detail}>
      <summary>{officer||office?"Volunteer assignments":"Your volunteer assignment"}</summary>
      <ul className="items">{shifts.map(shift=><li key={shift.id}>
        <strong>{shift.duty}</strong><p>{shift.volunteer} · {date.format(shift.starts_at)} – {date.format(shift.ends_at)}</p>
        {officer && !finished && shift.ends_at>new Date() && form("cancel-shift","Cancel shift",null,shift.id)}
      </li>)}</ul>
      {officer && !finished && members.length>0 && form("volunteer-shift","Assign shift",<>
        <label>Volunteer<select name="volunteer">{members.map(member=><option key={member.account_id} value={member.account_id}>{member.name}</option>)}</select></label>
        <label>Duty<input name="duty" required maxLength={160}/></label>
        <label>Shift starts ({timezone})<input name="starts" type="datetime-local" required/></label>
        <label>Shift ends ({timezone})<input name="ends" type="datetime-local" required/></label>
      </>)}
    </details>}
    {(outcome || (officer && state==="completed")) && <section className={styles.detail} aria-label="Event outcome">
      <h4>Event outcome</h4>
      {outcome ? <>
        <p className="prose-text">{outcome.summary}</p>
        <p>{outcome.verified} verified of {outcome.registered} registrations · {outcome.feedback_count} feedback responses</p>
        {outcome.feedback_average && <p>Average feedback: {outcome.feedback_average} of 5</p>}
        <p className="meta">Counts are a snapshot from the time of publication.</p>
      </> : form("outcome","Publish outcome",<label>Outcome summary for this event’s audience<textarea name="summary" required maxLength={2000}/></label>)}
    </section>}
    {(materials.length>0 || (officer && !finished)) && <details className={styles.detail}>
      <summary>Running order and promotion</summary>
      {materials.map(material=><section key={material.id} className="stack">
        <h4>{material.title}</h4>
        {(officer || office) && <p className="meta">{material.decision?statuses[material.decision]:"Awaiting office review"}</p>}
        <p className="prose-text"><strong>Running order</strong><br/>{material.running_order}</p>
        <p className="prose-text"><strong>Promotional copy</strong><br/>{material.promotion}</p>
        {material.decision_note && <p>Office note: {material.decision_note}</p>}
        {office && !finished && !material.decision && form("review-material","Record materials decision",<>
          <label>Decision<select name="decision"><option value="approved">Approve for event audience</option>
            <option value="declined">Request a revised version</option></select></label>
          <label>Reason<textarea name="reason" required maxLength={1000}/></label>
        </>,material.id)}
      </section>)}
      {officer && !finished && !materials.some(material=>!material.decision) && form("event-material","Submit materials for review",<>
        <label>Version title<input name="title" required maxLength={120}/></label>
        <label>Running order<textarea name="order" required maxLength={2000}/></label>
        <label>Promotional copy<textarea name="promotion" required maxLength={1200}/></label>
        <p className="meta">Approval makes this available to the event’s audience once published. Nothing is sent outside the app.</p>
      </>)}
    </details>}
  </>;
}
