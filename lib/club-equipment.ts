import { z } from "zod";
import { audit,WorkflowError } from "./assignments";
import { clubAccess,lockClubActor } from "./clubverse";
import { db,transaction } from "./db";
import type { Scope } from "./scope";

const unavailable=()=>new WorkflowError("This equipment action is unavailable.");
const note=z.string().trim().min(1).max(600);
const actions=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("equipment-checkout"),booking:z.uuid(),note}),
  z.object({operation:z.literal("equipment-clear"),booking:z.uuid()}),
  z.object({operation:z.literal("equipment-return"),booking:z.uuid(),note,condition:z.enum(["ready","inspection"])}),
]);
export function updateClubEquipment(scope:Scope,raw:unknown) {
  const input=actions.parse(raw);
  return transaction(async client=>{
    await lockClubActor(client,scope);
    const key=[scope.institution,input.booking];
    const {rows:[parent]}=await client.query<{club_id:string}>(`SELECT e.club_id FROM resource_booking b JOIN club_event e
      ON (e.institution_id,e.id)=(b.institution_id,b.event_id) WHERE (b.institution_id,b.id)=($1,$2)`,key);
    if (!parent) throw unavailable();
    const club=await clubAccess(client,scope,parent.club_id);
    const {rows:[booking]}=await client.query<{resource_id:string; requested_by:string; state:string; event_state:string; slot_ends:Date; slot_starts:Date}>(`
      SELECT b.resource_id,b.requested_by,b.state,e.state AS event_state,upper(b.slot) AS slot_ends,lower(b.slot) AS slot_starts FROM resource_booking b
      JOIN campus_resource r ON (r.institution_id,r.id)=(b.institution_id,b.resource_id)
      JOIN club_event e ON (e.institution_id,e.id)=(b.institution_id,b.event_id)
      WHERE (b.institution_id,b.id)=($1,$2) AND r.kind='equipment' FOR UPDATE OF b`,key);
    if (!booking) throw unavailable();
    const grant=await client.query(`SELECT 1 FROM resource_custodian WHERE (institution_id,resource_id,account_id)=($1,$2,$3)
      AND revoked_at IS NULL AND starts_at<=clock_timestamp() AND ends_at>clock_timestamp() FOR SHARE`,
      [scope.institution,booking.resource_id,scope.account]);
    if (!grant.rowCount || booking.requested_by===scope.account) throw unavailable();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`booking:${scope.institution}:${booking.resource_id}`]);
    if (input.operation==="equipment-clear") {
      const changed=await client.query(`UPDATE club_equipment_custody SET inspection_cleared_at=clock_timestamp()
        WHERE (institution_id,booking_id)=($1,$2) AND condition='inspection' AND inspection_cleared_at IS NULL`,key);
      if (!changed.rowCount) throw unavailable();
      await audit(client,scope,input.booking,"club.equipment_inspection_cleared");
      return;
    }
    if (input.operation==="equipment-checkout") {
      if (["cancelled","completed"].includes(booking.event_state)) throw unavailable();
      if (!(await client.query(`SELECT 1 FROM club_member cm WHERE (cm.institution_id,cm.club_id,cm.account_id)=($1,$2,$3) AND cm.state='active'
        AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id)=(cm.institution_id,cm.account_id)
          AND m.ended_at IS NULL AND ((m.role='student' AND $4<>'faculty') OR (m.role='faculty' AND $4<>'students')))`,
        [scope.institution,parent.club_id,booking.requested_by,club.audience])).rowCount)
        throw new WorkflowError("Only a current eligible club member may receive the equipment.");
      if ((await client.query(`SELECT 1 FROM club_equipment_custody WHERE (institution_id,resource_id)=($1,$2)
        AND condition='inspection' AND inspection_cleared_at IS NULL`,[scope.institution,booking.resource_id])).rowCount)
        throw new WorkflowError("This item needs inspection before the next handover.");
      if (booking.state!=="confirmed" || club.state!=="active" || booking.slot_ends<=new Date() ||
          booking.slot_starts.getTime()-Date.now()>86400000) throw new WorkflowError("Check out equipment only near the time of a confirmed booking.");
      const created=await client.query(`INSERT INTO club_equipment_custody
        (institution_id,booking_id,resource_id,recipient_id,handed_over_by,checkout_note)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[...key,booking.resource_id,booking.requested_by,scope.account,input.note]);
      if (!created.rowCount) throw new WorkflowError("This item is already checked out or has already been reconciled.");
      await audit(client,scope,input.booking,"club.equipment_checked_out");
      return;
    }
    const changed=await client.query(`UPDATE club_equipment_custody SET received_by=$3,returned_at=clock_timestamp(),return_note=$4,condition=$5
      WHERE (institution_id,booking_id)=($1,$2) AND returned_at IS NULL`,[...key,scope.account,input.note,input.condition]);
    if (!changed.rowCount) throw unavailable();
    await audit(client,scope,input.booking,"club.equipment_reconciled");
  });
}

export async function clubEquipment(scope:Scope,bookings:string[]) {
  if (!bookings.length) return new Map();
  type Custody={ booking_id:string;checked_out_at:Date|null;checkout_note:string|null;returned_at:Date|null;return_note:string|null;condition:string|null;inspection_cleared_at:Date|null; near_slot:boolean };
  const {rows}=await db.query<Custody>(`
    SELECT b.id AS booking_id,q.checked_out_at,q.checkout_note,q.returned_at,q.return_note,q.condition,q.inspection_cleared_at,
      upper(b.slot)>clock_timestamp() AND lower(b.slot)<=clock_timestamp()+interval '24 hours' AS near_slot
    FROM resource_booking b JOIN campus_resource r ON (r.institution_id,r.id)=(b.institution_id,b.resource_id) AND r.kind='equipment'
    LEFT JOIN club_equipment_custody q ON (q.institution_id,q.booking_id)=(b.institution_id,b.id)
    WHERE b.institution_id=$1 AND b.id=ANY($4::uuid[])
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)
      AND (b.requested_by=$2 OR EXISTS (SELECT 1 FROM resource_custodian g WHERE (g.institution_id,g.resource_id,g.account_id)=(b.institution_id,b.resource_id,$2)
        AND g.revoked_at IS NULL AND g.starts_at<=clock_timestamp() AND g.ends_at>clock_timestamp()))`,[scope.institution,scope.account,scope.role,bookings]);
  return new Map(rows.map(row=>[row.booking_id,row]));
}
