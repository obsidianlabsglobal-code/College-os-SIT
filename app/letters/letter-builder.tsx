"use client";

import { useCallback, useState } from "react";
import type { ActionState } from "../actions/workflow";
import { PreparedMessage } from "../experience/prepared-message";
import { requestLetter } from "../../lib/prepared-message";
import { ActionForm } from "../forms";
import { DayField } from "../day-field";
import { Field } from "../field";
import { caseAction } from "../actions/cases";
import type { Scope } from "../../lib/scope";
import { TemplatePreview } from "../experience/services-charts";

type Values = { type: "leave" | "permission"; recipient: string; from: string; through: string; reason: string };
/** One form with the letter beside it as it will read. Sending is one press; the letter can also only be copied. */
export function LetterBuilder({institution,person,affiliation,context,start,days}:{institution:string;person:string;affiliation:string;/** What the ask box understood. */start?:{type:"leave"|"permission";from?:string;through?:string};
  context?:Pick<Scope,"institution"|"role">;days:{iso:string;label:string}[]}) {
  const [v,setV]=useState<Values>({type:start?.type??"leave",recipient:"The Principal",from:start?.from??"",through:start?.through??start?.from??"",reason:""});
  // After it is sent the boxes are empty again, so a second press cannot send the same letter twice.
  const [sent,setSent]=useState(0);
  const settled=useCallback((state:ActionState)=>{if(!state.error){setV(now=>({...now,from:"",through:"",reason:""}));setSent(n=>n+1);}},[]);
  const set=(change:Partial<Values>)=>setV(now=>({...now,...change}));
  const letter=requestLetter({type:v.type,institution,person,affiliation,recipient:v.recipient,firstDate:v.from,lastDate:v.through||v.from,reason:v.reason});
  const boxes=<>
    <Field label="Request type" name="type" as="select" value={v.type} onChange={event=>set({type:event.target.value==="permission"?"permission":"leave"})}>
      <option value="leave">Leave request</option><option value="permission">Permission request</option></Field>
    <Field label="Addressed to" name="recipient" missing="Say who the letter is to." maxLength={100} required value={v.recipient} onChange={event=>set({recipient:event.target.value})}/>
    <DayField key={sent} label="From date" name="from" days={days} start={v.from} required onDay={from=>set({from,through:v.through&&v.through>from?v.through:from})}/>
    <Field label="Through date" name="through" type="date" missing="Choose the last day." required hint="The same day for one day." value={v.through} onChange={event=>set({through:event.target.value})}/>
    <Field label={v.type==="leave"?"Brief reason (optional)":"Purpose of request"} name="reason" as="textarea" missing="Say what you need permission for." maxLength={250} required={v.type==="permission"} hint="Share only what is necessary."
      value={v.reason} onChange={event=>set({reason:event.target.value})}/>
  </>;
  return <div className="grid">
    <section className="panel stack" aria-labelledby="letter-setup">
      <h2 id="letter-setup">Write your letter</h2>
      <p className="meta">From {person} · {affiliation}.{context&&" Only you and the office can read it."}</p>
      {context ? <ActionForm action={caseAction} context={context} operation="letter" label="Send to the office" once onSettled={settled}>{boxes}</ActionForm> : <div className="form">{boxes}</div>}
    </section>
    {letter ? <div className="stack">
      {/* Row 155: the letter laid out the way it will read on paper. */}
      <TemplatePreview college={institution} heading={v.type==="leave"?"Leave request":"Permission request"} body={letter} stamp="Draft · not sent" tone="draft"
        footer={context?"This is what the office gets when you press Send to the office.":"Nothing has been sent. Copy it to use it."}/>
      <PreparedMessage title="Your letter draft" buttonLabel="Copy letter" messageLabel="Letter text"
      message={letter} description="To send it yourself instead, copy the words."/>
    </div> :
      <section className="panel"><h2>Preview</h2><p className="meta">{v.from&&v.through&&v.through<v.from?"The last day cannot be before the first day.":"Choose the days and your letter appears here as it will read."}</p></section>}
  </div>;
}
