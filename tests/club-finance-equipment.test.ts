import "../scripts/environment";
import assert from "node:assert/strict";
import { after,test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { fixtures,demoEmail } from "../scripts/fixtures";
import { db } from "../lib/db";
import { changeClub } from "../lib/clubverse";
import { changeResource } from "../lib/resource-booking";
import { clubFinance,updateClubFinance } from "../lib/club-finance";
import { clubEquipment,updateClubEquipment } from "../lib/club-equipment";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([db.end(),owner.end()]);});
const stamp=(offset:number)=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata"})
  .format(new Date(Date.now()+offset)).replace(" ","T");
async function actor(alias:string,role:Scope["role"],institution=fixtures.institution):Promise<Scope> {
  const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution};
}
async function recognized(founder:Scope,admin:Scope) {
  const id=await changeClub(founder,{operation:"draft",name:`Fictional initiative ${randomUUID()}`,purpose:"Campus work.",
    rules:"Open to campus.",joining:"open",audience:"campus",category:"technical"});
  for (const [revision,next,who] of [[0,"submitted",founder],[1,"under_review",admin],[2,"approved",admin]] as const)
    await changeClub(who,{operation:"proposal",id,revision,next});
  return id;
}

// covers: CL-033, CL-034, CL-050
test("office authorizes budgets or sponsorship separately and records evidence without overspending",async()=>{
  const founder=await actor("faculty","faculty"), office=await actor("admin","admin"),
    student=await actor("student","student"), cross=await actor("tenant","student",fixtures.otherInstitution);
  const club=await recognized(founder,office);
  const request={operation:"finance-request",club,kind:"budget",title:"Consumables",purpose:"Lab event supplies",amount:"10.50"};
  await assert.rejects(updateClubFinance(student,request),/unavailable/);
  assert.throws(()=>updateClubFinance(founder,{...request,amount:"5.001"}),/invalid/i);
  const budget=await updateClubFinance(founder,request);
  const sponsorship={...request,kind:"sponsorship",title:"Fictional sponsor proposal",amount:"22.30"};
  await assert.rejects(updateClubFinance(founder,sponsorship),/Name the sponsor/);
  const sponsor=await updateClubFinance(founder,{...sponsorship,sponsor:"Fictional Components Ltd",
    message:"Our club invites you to support the fictional lab event with consumables."});
  const sent={operation:"sponsor-sent",club,id:sponsor};
  await assert.rejects(updateClubFinance(founder,sent),/only after the college office approves/,"no outreach before approval");
  await assert.rejects(updateClubFinance(student,sent),/unavailable/);
  await assert.rejects(updateClubFinance(founder,{...sent,id:budget}),/unavailable/,"budgets have no sponsor outreach");
  const declinedSponsor=await updateClubFinance(founder,{...sponsorship,title:"Declined sponsor idea",sponsor:"Fictional Rival Ltd",message:"A second fictional request."});
  await updateClubFinance(office,{operation:"finance-review",club,id:declinedSponsor,decision:"declined",reason:"Not this term."});
  await assert.rejects(updateClubFinance(founder,{...sent,id:declinedSponsor}),/only after the college office approves/);
  const evidence={operation:"finance-evidence",club,id:budget,amount:"6.00",reference:"Training receipt 001",summary:"Recorded fictional materials invoice."};
  await assert.rejects(updateClubFinance(office,evidence),/approved budget/);
  await assert.rejects(updateClubFinance(founder,{operation:"finance-review",club,id:budget,decision:"approved",reason:"Ready."}),/unavailable/);
  for (const id of [budget,sponsor]) await updateClubFinance(office,{operation:"finance-review",club,id,decision:"approved",reason:"Demo review."});
  await assert.rejects(updateClubFinance(office,{...evidence,id:sponsor}),/approved budget/);
  await updateClubFinance(office,evidence);
  await assert.rejects(updateClubFinance(office,{...evidence,amount:"0.01"}),/already linked/);
  await assert.rejects(updateClubFinance(office,{...evidence,amount:"4.51",reference:"Receipt 002"}),/exceed/i);
  await updateClubFinance(office,{...evidence,amount:"4.50",reference:"Receipt 002"});
  const row=(await clubFinance(founder,club)).find(r=>r.id===budget);
  assert.equal(row?.amount_paise,1050);
  assert.deepEqual(row?.evidence.map(e=>e.amount_paise),[600,450]);
  assert.equal((await clubFinance(office,club)).find(r=>r.id===sponsor)?.decision,"approved");
  await assert.rejects(updateClubFinance(office,sent),/unavailable/,"the office approves; a club officer records outreach");
  await updateClubFinance(founder,sent);
  await assert.rejects(updateClubFinance(founder,sent),/unavailable/,"outreach is recorded once");
  const approvedSponsor=(await clubFinance(founder,club)).find(r=>r.id===sponsor);
  assert.equal(approvedSponsor?.sponsor_message,"Our club invites you to support the fictional lab event with consumables.");
  assert.ok(approvedSponsor?.sent_at instanceof Date);
  assert.equal((await clubFinance(founder,club)).find(r=>r.id===declinedSponsor)?.sent_at,null);
  await assert.rejects(db.query("UPDATE club_finance_request SET sponsor_message='Changed after approval' WHERE (institution_id,id)=($1,$2)",
    [fixtures.institution,sponsor]),/permission denied/,"the approved message cannot be edited by the app");
  assert.deepEqual(await clubFinance(student,club),[]);
  assert.deepEqual(await clubFinance(cross,club),[]);
});

// covers: CL-036
test("equipment requires a custodian and a confirmed booking; inspection blocks reuse until cleared",async()=>{
  const founder=await actor("faculty","faculty"), office=await actor("admin","admin"),
    cross=await actor("tenant","student",fixtures.otherInstitution);
  const club=await recognized(founder,office);
  const equipment=await changeResource(office,{operation:"create",name:`Training meter ${randomUUID()}`,kind:"equipment",location:"Fictional lab"});
  try {
    await changeResource(office,{operation:"grant",resource:equipment,account:office.account,days:7});
    async function booking(delta:number) {
      const event=await changeClub(founder,{operation:"event-draft",club,title:"Fictional practice",location:"Lab",requirements:"None.",
        capacity:5,audience:"eligible",starts:stamp(delta),ends:stamp(delta+3600000)});
      return changeResource(founder,{operation:"request",event,resource:equipment});
    }
    const first=await booking(3600000), second=await booking(10800000);
    const checkout={operation:"equipment-checkout",booking:first,note:"Checked before handover."};
    await assert.rejects(updateClubEquipment(founder,checkout),/unavailable/);
    await assert.rejects(updateClubEquipment(office,checkout),/confirmed booking/);
    for (const id of [first,second]) await changeResource(office,{operation:"confirm",booking:id,revision:0});
    await updateClubEquipment(office,checkout);
    assert.ok((await clubEquipment(founder,[first])).get(first)?.checked_out_at);
    assert.equal((await clubEquipment(cross,[first])).size,0);
    await assert.rejects(updateClubEquipment(office,{...checkout,booking:second}),/already checked out/);
    await updateClubEquipment(office,{operation:"equipment-return",booking:first,note:"Connector is loose.",condition:"inspection"});
    assert.equal((await clubEquipment(founder,[first])).get(first)?.condition,"inspection");
    await assert.rejects(updateClubEquipment(office,{...checkout,booking:second}),/needs inspection/);
    await updateClubEquipment(office,{operation:"equipment-clear",booking:first});
    assert.ok((await clubEquipment(office,[first])).get(first)?.inspection_cleared_at);
    await updateClubEquipment(office,{...checkout,booking:second});
    await updateClubEquipment(office,{operation:"equipment-return",booking:second,note:"Returned intact.",condition:"ready"});
    assert.ok((await clubEquipment(office,[second])).get(second)?.returned_at);
  } finally {
    // The full suite shares its fictional database with the browser checks.
    const fixture = [office.institution, equipment];
    const client = await owner.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM club_equipment_custody WHERE institution_id=$1 AND resource_id=$2",fixture);
      await client.query("DELETE FROM resource_booking WHERE institution_id=$1 AND resource_id=$2",fixture);
      await client.query("DELETE FROM resource_custodian WHERE institution_id=$1 AND resource_id=$2",fixture);
      await client.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2",fixture);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
});
