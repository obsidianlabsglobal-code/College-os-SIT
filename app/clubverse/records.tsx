import type { ReactNode } from "react";
import { ActionForm } from "../forms";
import { clubRecordAction } from "../actions/club-records";
import type { Scope } from "../../lib/scope";
import type { clubRecords } from "../../lib/club-records";
import styles from "./event-operations.module.css";
import { localeDateFormat } from "../../lib/locale-format";

type Data=Awaited<ReturnType<typeof clubRecords>>;
const archiveLabels:Record<string,string>={decision:"Decision",document:"Document",custody:"Custody record"};
export function ClubRecords({current,club,officer,member,data,timezone}:{
  current:Scope; club:string; officer:boolean; member:boolean; data:Data; timezone:string;
}) {
  const office=current.role==="admin";
  if (!office && !member) return null;
  const date=localeDateFormat({dateStyle:"medium",timeStyle:"short",timeZone:timezone});
  const form=(operation:string,label:string,children:ReactNode,fields:Record<string,string>={})=>
    <ActionForm action={clubRecordAction} context={current} operation={operation} label={label} secondary>
      <input type="hidden" name="club" value={club}/>
      {Object.entries(fields).map(([name,value])=><input key={name} type="hidden" name={name} value={value}/>)}
      {children}
    </ActionForm>;
  return <section className="panel stack" aria-label="Meetings, achievements and archives">
    <h2>Club records</h2>
    <details className={styles.detail}><summary>Meetings and minutes</summary>
      {!data.meetings.length&&<p className="empty-state">No meetings have been scheduled.</p>}
      {data.meetings.map(meeting=><article key={meeting.id} className="stack">
        <h3>{meeting.title}</h3><p>{date.format(meeting.starts_at)} · {meeting.location}</p>
        <p className="prose-text">{meeting.agenda}</p>
        {meeting.cancelled_at&&<p>Cancelled</p>}
        {meeting.minutes&&<p className="prose-text"><strong>Minutes</strong><br/>{meeting.minutes}</p>}
        {officer && !meeting.cancelled_at && !meeting.minutes && <>
          {meeting.starts_at<=new Date() && form("club-minutes","Record meeting minutes",
            <label>Minutes<textarea name="minutes" required maxLength={3000}/></label>,{id:meeting.id})}
          {form("club-meeting-cancel","Cancel meeting",null,{id:meeting.id})}
        </>}
      </article>)}
      {officer&&form("club-meeting","Schedule a meeting",<>
        <label>Meeting title<input name="title" required maxLength={120}/></label>
        <label>Meeting date and time ({timezone})<input name="starts" type="datetime-local" required/></label>
        <label>Venue or video link<input name="location" required maxLength={120}/></label>
        <label>Agenda<textarea name="agenda" required maxLength={2000}/></label>
      </>)}
    </details>
    <details className={styles.detail}><summary>Achievements</summary>
      {!data.achievements.length&&<p className="empty-state">No achievement claims are visible to you.</p>}
      {data.achievements.map(item=><article key={item.id} id={`item-${item.id}`} className="stack">
        <h3>{item.title}</h3><p>{item.requester} · Evidence: {item.source}</p>
        <p>{item.decision==="verified"?"Verified":item.decision==="declined"?"Not verified":"Awaiting review"}</p>
        {(office||officer) && !item.mine && !item.decision && form("achievement-review","Record achievement decision",
          <label>Decision<select name="decision"><option value="verified">Verify school evidence</option>
            <option value="declined">Decline claim</option></select></label>,{id:item.id})}
      </article>)}
      {member&&data.sources.filter(s=>!data.achievements.some(a=>a.mine&&a.source_id===s.id)).map(source=><details key={source.id}>
        <summary>Claim achievement from {source.title}</summary>
        {form("achievement-claim","Submit evidence-linked claim",<label>Achievement title<input name="title" required maxLength={140}/></label>,
          {source:source.id,kind:source.kind})}
      </details>)}
    </details>
    <details className={styles.detail}><summary>Community archive</summary>
      {!data.archive.length&&<p className="empty-state">No archive records are visible to you.</p>}
      {data.archive.map(item=><article key={item.id} id={`item-${item.id}`} className="stack">
        <h3>{item.title}</h3><p>{archiveLabels[item.kind]} · {item.reference}</p><p className="prose-text">{item.summary}</p>
        {(office||officer)&&<p>{item.decision==="approved"?"Approved":item.decision==="declined"?"Declined":"Awaiting office review"}</p>}
        {office && !item.decision && form("archive-review","Record archive decision",
          <label>Decision<select name="decision"><option value="approved">Approve for archive</option>
            <option value="declined">Decline record</option></select></label>,{id:item.id})}
      </article>)}
      {officer&&form("archive-submit","Submit record for archival",<>
        <label>Record type<select name="kind"><option value="decision">Decision</option>
          <option value="document">Document</option><option value="custody">Custody record</option></select></label>
        <label>Record title<input name="title" required maxLength={140}/></label>
        <label>Approved source or office reference<input name="reference" required maxLength={160}/></label>
        <label>Archive summary<textarea name="summary" required maxLength={2000}/></label>
      </>)}
    </details>
  </section>;
}
