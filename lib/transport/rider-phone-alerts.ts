import type {PoolClient} from "pg";
import {transportLabel} from "./display-labels";

// TR-018, TR-019, TR-021: a published trip notice (delay or disruption, cancellation, replacement bus, all-clear) also
// queues a phone alert for each rider who received it in the app and asked for phone alerts in Transport. The worker
// wakes their phones (lib/push.ts deliverPush); the phone fetches the notice text from NEXUS under the rider's session.
// Recipients are exactly the notice's receipts, so only affected riders of this college are reached. A rider who muted
// bus alerts for phones in Notifications is recorded as muted by the insert trigger and never woken.
export type RiderAlertTopic = "all_clear"|"replacement"|"trip_cancelled"|string;
export type NoticeBodies = {en:string;kn:string;aboardEn:string;aboardKn:string};

/** Whole characters only, at most `bytes` UTF-8 bytes (the column checks hold whatever the database encoding). */
export function clip(text:string,bytes:number){
  if(Buffer.byteLength(text)<=bytes)return text;
  let out="";
  for(const ch of text){ if(Buffer.byteLength(out+ch+"…")>bytes)break; out+=ch; }
  return out+"…";
}

export async function queueRiderPhoneAlerts(c:PoolClient,{tenant,incident,sequence,mode,topic,bodies}:
  {tenant:string;incident:string;sequence:number;mode:string;topic:RiderAlertTopic;bodies:NoticeBodies}){
  const practice=mode==="simulated"?"SIMULATED. ":"";
  const en=clip(`${practice}Bus update: ${transportLabel(topic,"en")}`,120),kn=clip(`${practice}ಬಸ್ ಮಾಹಿತಿ: ${transportLabel(topic,"kn")}`,120);
  const {rows}=await c.query<{id:string;account_id:string}>(`INSERT INTO push_message(institution_id,account_id,title,body,url,kind)
    SELECT r.institution_id,r.student_id,CASE r.locale WHEN 'kn' THEN $4 ELSE $5 END,
      CASE WHEN r.audience='aboard' THEN CASE r.locale WHEN 'kn' THEN $9 ELSE $8 END ELSE CASE r.locale WHEN 'kn' THEN $7 ELSE $6 END END,
      '/transport?institution='||r.institution_id::text||'&role=student','bus'
    FROM transport_disruption_receipt r
    JOIN transport_rider_preference p ON (p.institution_id,p.student_id)=(r.institution_id,r.student_id) AND p.phone_alerts
    WHERE r.institution_id=$1 AND r.disruption_id=$2 AND r.notice_sequence=$3 RETURNING id::text,account_id`,
    [tenant,incident,sequence,kn,en,clip(bodies.en,300),clip(bodies.kn,300),clip(bodies.aboardEn,300),clip(bodies.aboardKn,300)]);
  // The queued messages, so the caller can wake them after commit and tell nobody twice (lib/transport/bus-alerts.ts).
  return {ids:rows.map(r=>r.id),accounts:rows.map(r=>r.account_id)};
}
