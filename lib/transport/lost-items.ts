import {z} from "zod";
import type {Scope} from "../scope";
import {audit,WorkflowError} from "../assignments";
import {db,transaction} from "../db";
import {accountInActiveDepartmentSql} from "../active-departments";
import {holdRiderDepartment,holdTransportMember,transportMemberSql} from "./catalog";
import {once} from "../send-once";
export const itemCategories=["bag","electronics","clothing","documents","other"] as const;
const entry=z.object({trip:z.uuid(),category:z.enum(itemCategories),details:z.string().trim().min(3).max(300)});
const form=z.discriminatedUnion("operation",[
  entry.extend({operation:z.literal("report-lost-item")}),
  entry.extend({operation:z.literal("record-found-item")}),
  z.object({operation:z.literal("resolve-lost-item"),lost:z.uuid(),found:z.uuid()}),
]);
const unavailable=()=>new WorkflowError("This item or trip is not available.");
export function changeLostItem(s:Scope,raw:unknown,key?:string){
  const i=form.parse(raw);
  return transaction(c=> once(c, s, "transport-item", key, i, async () => {
    const isRider=i.operation==="report-lost-item";
    await holdTransportMember(c,s,isRider?"student":"transport",isRider);
    if(isRider)await holdRiderDepartment(c,s);
    if(i.operation==="resolve-lost-item"){
      const {rows}=await c.query<{id:string;kind:string;trip_id:string;category:string;closed_at:Date|null}>(`
        SELECT id,kind,trip_id,category,closed_at FROM transport_lost_item
        WHERE institution_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`,[s.institution,[i.lost,i.found]]);
      const lost=rows.find(x=>x.id===i.lost&&x.kind==="lost"),found=rows.find(x=>x.id===i.found&&x.kind==="found");
      if(!lost||!found||lost.closed_at||found.closed_at||lost.trip_id!==found.trip_id||lost.category!==found.category)throw unavailable();
      await c.query(`UPDATE transport_lost_item SET closed_at=clock_timestamp(),closed_by=$4,match_id=CASE WHEN id=$2 THEN $3 ELSE $2 END
        WHERE institution_id=$1 AND id IN ($2,$3)`,[s.institution,i.lost,i.found,s.account]);
      await audit(c,s,i.lost,"transport.lost_item_returned");return i.lost;
    }
    const {rowCount}=await c.query(`SELECT t.id FROM transport_trip t WHERE t.institution_id=$1 AND t.id=$2 AND t.started_at IS NOT NULL
      AND t.started_at>clock_timestamp()-interval '30 days'
      AND (t.mode='simulated' OR $5::boolean)
      AND (NOT $3::boolean OR EXISTS (SELECT 1 FROM transport_trip_rider r
        WHERE (r.institution_id,r.trip_id)=(t.institution_id,t.id) AND r.student_id=$4)) FOR SHARE OF t`,
      [s.institution,i.trip,isRider,s.account,process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true"]);
    if(!rowCount)throw unavailable();
    const {rows:[item]}=await c.query<{id:string}>(`INSERT INTO transport_lost_item(institution_id,trip_id,opened_by,kind,category,details)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[s.institution,i.trip,s.account,isRider?"lost":"found",i.category,i.details]);
    await audit(c,s,item.id,isRider?"transport.lost_item_reported":"transport.found_item_recorded");
    return item.id;
  }));
}
type Trip={id:string;label:string;day:string};
type LostItem={id:string;trip:string;kind:"lost"|"found";category:typeof itemCategories[number];details:string;closed:boolean};
export async function transportLostItems(s:Scope){
  if(s.role!=="student"&&s.role!=="transport")return {trips:[] as Trip[],items:[] as LostItem[]};
  const rider=s.role==="student";
  const args=[s.institution,s.account,rider,process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true",s.role];
  const allowed=`t.institution_id=$1 AND (t.mode='simulated' OR $4::boolean) AND EXISTS (${transportMemberSql("$2","$5")})
    AND (NOT $3::boolean OR ${accountInActiveDepartmentSql("$2")})`;
  const [trips,items]=await Promise.all([
    db.query<Trip>(`SELECT t.id,r.label,to_char(t.service_on,'YYYY-MM-DD') AS day FROM transport_trip t
      JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
      WHERE ${allowed} AND t.started_at>clock_timestamp()-interval '30 days'
      AND (NOT $3::boolean OR EXISTS (SELECT 1 FROM transport_trip_rider b
        WHERE (b.institution_id,b.trip_id)=(t.institution_id,t.id) AND b.student_id=$2))
      ORDER BY t.started_at DESC LIMIT 60`,args),
    db.query<LostItem>(`SELECT l.id,l.trip_id AS trip,l.kind,l.category,l.details,l.closed_at IS NOT NULL AS closed
      FROM transport_lost_item l JOIN transport_trip t ON (t.institution_id,t.id)=(l.institution_id,l.trip_id)
      WHERE ${allowed} AND (NOT $3::boolean OR (l.kind='lost' AND l.opened_by=$2))
      ORDER BY l.opened_at DESC LIMIT 150`,args)
  ]);
  return {trips:trips.rows,items:items.rows};
}
