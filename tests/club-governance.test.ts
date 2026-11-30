import "../scripts/environment";
import assert from "node:assert/strict";
import { after,test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { fixtures,demoEmail } from "../scripts/fixtures";
import { db } from "../lib/db";
import { changeClub } from "../lib/clubverse";
import { clubCollaboration, clubView, officerClub, officerClubs } from "../lib/club-views";
import { clubElections,updateClubElection } from "../lib/club-elections";
import { governanceRecord,recognitionView,updateRecognition } from "../lib/club-recognition";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([db.end(),owner.end()]);});
const localDate=(delta:number)=>new Date(Date.now()+delta*86400000).toLocaleDateString("sv-SE",{timeZone:"Asia/Kolkata"});
const stamp=(offset:number)=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata"})
  .format(new Date(Date.now()+offset)).replace(" ","T");
async function actor(alias:string,role:Scope["role"],institution=fixtures.institution):Promise<Scope> {
  const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution};
}

// covers: CL-012, CL-025, CL-026, CL-027, CL-048, CL-049
test("leadership organization follows versioned recognition, founding consent, officer terms and office-approved private elections",async()=>{
  const lead=await actor("student","student"), cofounder=await actor("outsider","student"), office=await actor("admin","admin"),
    faculty=await actor("faculty","faculty"), cross=await actor("tenant","student",fixtures.otherInstitution);
  const campus={operation:"recognition-policy",requirements:"Require two founding members.",minimum:2,elections:"yes"};
  await assert.rejects(updateRecognition(lead,campus),/unavailable/);
  await updateRecognition(office,campus);
  try {
    const id=await changeClub(lead,{operation:"draft",name:`Student representation ${randomUUID()}`,purpose:"Student voice.",
      rules:"Elections do not automatically grant roles.",category:"service",template:"student-leadership",audience:"students",joining:"open"});
    const submit={operation:"proposal",id,revision:0,next:"submitted"} as const;
    await assert.rejects(changeClub(lead,submit),/at least 2/);
    await assert.rejects(updateRecognition(lead,{operation:"invite-founder",proposal:id,email:demoEmail("faculty"),initial:"officer"}),/eligible/);
    await updateRecognition(lead,{operation:"invite-founder",proposal:id,email:demoEmail("outsider"),initial:"officer"});
    await assert.rejects(changeClub(lead,submit),/must accept/);
    await assert.rejects(updateRecognition(cross,{operation:"accept-founder",proposal:id}),/unavailable/);
    assert.equal((await recognitionView(cofounder)).invites.find(i=>i.id===id)?.mine,true);
    assert.equal((await recognitionView(faculty)).invites.some(i=>i.id===id),false);
    await updateRecognition(cofounder,{operation:"accept-founder",proposal:id});
    await changeClub(lead,submit);
    const originalRevision=(await recognitionView(lead)).policy?.revision;
    await updateRecognition(office,{...campus,requirements:"Later proposals require three founders.",minimum:3});
    await changeClub(office,{operation:"proposal",id,revision:1,next:"under_review"});
    await changeClub(office,{operation:"proposal",id,revision:2,next:"approved",note:"Approved under the submitted policy."});
    const record=await governanceRecord(lead,id);
    assert.equal(record?.policy_revision,originalRevision);
    assert.equal(record?.effective_rules,"Elections do not automatically grant roles.");
    assert.equal(record?.reviewer,"Mira Bose","the reviewing office account is retained");
    assert.equal(record?.founder,"Asha Sen","the accountable founding lead is retained");
    assert.ok(record?.approved_at instanceof Date);
    assert.equal(await governanceRecord(faculty,id),null);
    assert.equal((await clubView(cofounder,id))?.officer,true);

    const grant=(await clubView(lead,id))?.grants.find(g=>g.kind==="officer");
    assert.ok(grant);
    await changeClub(lead,{operation:"revoke",club:id,grant:grant.id});
    const term={operation:"grant",club:id,person:cofounder.account,kind:"officer",starts:localDate(1),ends:localDate(3)} as const;
    await changeClub(lead,term);
    assert.equal((await clubView(cofounder,id))?.officer,false,"future term grants no access before its start");
    const termId=(await clubView(lead,id))?.grants.find(g=>g.kind==="officer")?.id;
    assert.ok(termId);
    await owner.query("UPDATE club_grant SET valid_from=now()-interval '1 day' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,termId]);
    assert.equal((await officerClubs(cofounder)).some(c=>c.id===id),true);
    await owner.query("UPDATE club_grant SET valid_until=now()-interval '1 second' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,termId]);
    assert.equal((await officerClubs(cofounder)).some(c=>c.id===id),false);
    assert.equal((await clubView(cofounder,id))?.lead,false,"term expiry does not appoint a successor");
    assert.equal((await clubView(lead,id))?.lead,true);

    const plan={operation:"propose-election",club:id,title:"Next club representative",first:lead.account,second:cofounder.account,
      opens:stamp(3600000),closes:stamp(7200000)};
    await assert.rejects(updateClubElection(cofounder,plan),/unavailable/);
    await updateRecognition(office,{...campus,elections:"no"});
    await assert.rejects(updateClubElection(lead,plan),/approved election policy/,"no election without a policy that allows one");
    await updateRecognition(office,campus);
    const election=await updateClubElection(lead,plan);
    assert.equal((await clubElections(cofounder,id)).elections.length,0,"unapproved election stays private");
    const vote={operation:"vote-election",club:id,election,candidate:cofounder.account};
    await assert.rejects(updateClubElection(cofounder,vote),/unavailable/);
    await updateClubElection(office,{operation:"approve-election",club:id,election});
    await assert.rejects(updateClubElection(cofounder,vote),/unavailable/);
    await owner.query("UPDATE club_election SET opens_at=now()-interval '10 minutes' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,election]);
    await updateClubElection(cofounder,vote);
    await assert.rejects(updateClubElection(cofounder,vote),/already voted/);
    assert.ok((await clubElections(office,id)).candidates.every(c=>c.votes===null),"no live vote totals");
    assert.equal((await clubElections(cross,id)).elections.length,0);
    await owner.query("UPDATE club_election SET closes_at=now()-interval '1 second' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,election]);
    await updateClubElection(office,{operation:"close-election",club:id,election});
    assert.equal((await clubElections(lead,id)).candidates.find(c=>c.account_id===cofounder.account)?.votes,1);
    assert.equal((await clubView(cofounder,id))?.officer,false,"a vote result does not create a grant");

    // Succession: only an office-approved handover moves the lead role; the outgoing lead's grants end.
    await changeClub(lead,{operation:"handover",club:id,person:cofounder.account,note:"Hand over the representation calendar."});
    const handover=(await clubView(office,id))?.handovers.find(h=>!h.approved_at && !h.cancelled_at);
    assert.ok(handover);
    assert.equal((await clubView(cofounder,id))?.lead,false,"a submitted handover grants nothing yet");
    await changeClub(office,{operation:"approve-handover",club:id,id:handover.id});
    assert.equal((await clubView(cofounder,id))?.lead,true);
    assert.equal((await clubView(lead,id))?.lead,false);
  } finally {
    await updateRecognition(office,{...campus,requirements:"Use the regular recognition review.",minimum:1,elections:"no"});
  }
});

// covers: CL-025
test("officer list, chosen club and collaboration consent use the current officer term",async()=>{
  const lead=await actor("student","student"), member=await actor("outsider","student"), office=await actor("admin","admin");
  const participant={account:member.account,role:member.role};
  const baseline=await clubCollaboration(office,[participant]);
  assert.ok(baseline);
  const baselineCount=baseline.clubs;
  const club=await changeClub(lead,{operation:"draft",name:`Fictional term check ${randomUUID()}`,
    purpose:"Training for club leadership.",rules:"Open to the college.",joining:"open",audience:"campus",category:"technical"});
  try {
    for (const [revision,next,who] of [[0,"submitted",lead],[1,"under_review",office],[2,"approved",office]] as const)
      await changeClub(who,{operation:"proposal",id:club,revision,next});
    await changeClub(member,{operation:"join",club});
    await changeClub(lead,{operation:"grant",club,person:member.account,kind:"officer",starts:localDate(1),ends:localDate(3)});
    const setTerm=(assignments:string)=>owner.query(`UPDATE club_grant SET ${assignments}
      WHERE (institution_id,club_id,account_id)=($1,$2,$3) AND kind='officer' AND ended_at IS NULL RETURNING id`,
      [office.institution,club,member.account]);
    async function expectEligibility(current:boolean) {
      assert.equal((await officerClubs(member)).some(row=>row.id===club),current);
      assert.equal((await officerClub(member,club))?.id,current ? club : undefined);
      assert.equal((await clubCollaboration(office,[participant]))?.clubs,baselineCount+Number(current));
    }
    await expectEligibility(false);
    assert.equal((await setTerm("valid_from=now()-interval '1 day'")).rowCount,1);
    await expectEligibility(true);
    assert.equal((await setTerm("valid_until=now()-interval '1 second'")).rowCount,1);
    await expectEligibility(false);
  } finally {
    const key=[office.institution,club];
    await owner.query("DELETE FROM club_grant WHERE (institution_id,club_id)=($1,$2)",key);
    await owner.query("DELETE FROM club_member WHERE (institution_id,club_id)=($1,$2)",key);
    await owner.query("DELETE FROM club_governance_record WHERE (institution_id,club_id)=($1,$2)",key);
    await owner.query("DELETE FROM club WHERE (institution_id,id)=($1,$2)",key);
    await owner.query("DELETE FROM club_proposal WHERE (institution_id,id)=($1,$2)",key);
  }
});
