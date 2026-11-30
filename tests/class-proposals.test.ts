// covers: FC-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { changeClass, sessionDetail } from "../lib/academic-day";
import { classProposals, proposeClassChange, rejectClassProposal } from "../lib/class-proposals";
import { db } from "../lib/db";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
for (const url of [process.env.DATABASE_URL,process.env.MIGRATION_DATABASE_URL]) {
  if (!url || !["127.0.0.1","localhost"].includes(new URL(url).hostname)) throw new Error("Use a local fictional test database.");
}
const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([owner.end(),db.end()]);});
test("faculty time proposals remain private, require current grants and release atomically through office class moves",async()=>{
  const actors=await Promise.all(["faculty","admin","student","outsider"].map(async name=>{
    const {rows:[u]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(name)]);
    return {account:u.id,institution:f.institution,role:(name==="outsider" ? "faculty" : name)} as Scope;
  }));
  const [faculty,admin,student,outsider]=actors;
  const room=randomUUID();
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Proposal test room','room','Fictional campus')",[f.institution,room]);
  const day=new Date(Date.now()+20*86400000).toISOString().slice(0,10);
  let session:string|undefined;
  let conflict:string|undefined;
  try{
    session=await changeClass(admin,{operation:"draft",room,offering:f.offering,faculty:faculty.account,start:day+"T03:00",end:day+"T03:30",weeks:1});
    await changeClass(admin,{operation:"publish",session,revision:0});
    const raw={session,revision:1,start:day+"T04:00",end:day+"T04:30",reason:"Fictional teaching commitment"};
    await assert.rejects(proposeClassChange(student,raw));
    await assert.rejects(proposeClassChange(outsider,raw));
    await assert.rejects(proposeClassChange({...faculty,institution:f.otherInstitution},raw));
    await assert.rejects(proposeClassChange(faculty,{...raw,revision:0}));
    const id=await proposeClassChange(faculty,raw);
    const original=(await sessionDetail(faculty,session))!.row.start.getTime();
    assert.equal((await classProposals(student,session)).length,0);
    assert.equal((await classProposals(outsider,session)).length,0);
    await assert.rejects(proposeClassChange(faculty,raw));
    await assert.rejects(changeClass(faculty,{operation:"move",proposal:id,...raw}));
    await assert.rejects(changeClass(admin,{operation:"move",proposal:id,...raw,start:day+"T05:00"}));
    assert.equal((await classProposals(admin,session))[0].status,"pending");
    await owner.query("UPDATE department SET active=false WHERE institution_id=$1 AND id=(SELECT department_id FROM course WHERE institution_id=$1 AND id=(SELECT course_id FROM offering WHERE institution_id=$1 AND id=$2))",[f.institution,f.offering]);
    try { await assert.rejects(changeClass(admin,{operation:"move",proposal:id,...raw})); }
    finally { await owner.query("UPDATE department SET active=true WHERE institution_id=$1 AND id=(SELECT department_id FROM course WHERE institution_id=$1 AND id=(SELECT course_id FROM offering WHERE institution_id=$1 AND id=$2))",[f.institution,f.offering]); }
    await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty' AND ended_at IS NULL",[f.institution,f.offering,faculty.account]);
    try { await assert.rejects(changeClass(admin,{operation:"move",proposal:id,...raw})); }
    finally { await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[f.institution,f.offering,faculty.account]); }
    assert.equal((await classProposals(admin,session))[0].status,"pending");
    conflict=await changeClass(admin,{operation:"draft",room,offering:f.offering,faculty:faculty.account,start:raw.start,end:raw.end,weeks:1});
    await changeClass(admin,{operation:"publish",session:conflict,revision:0});
    await assert.rejects(changeClass(admin,{operation:"move",proposal:id,...raw}));
    assert.equal((await classProposals(admin,session))[0].status,"pending");
    await changeClass(admin,{operation:"cancel",session:conflict,revision:1,reason:"End fictional conflict"});
    await owner.query(`CREATE FUNCTION fail_proposal_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.action='class.change_approved' THEN RAISE EXCEPTION 'fictional audit failure'; END IF; RETURN NEW; END $$`);
    await owner.query("CREATE TRIGGER fail_proposal_audit BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION fail_proposal_audit()");
    try { await assert.rejects(changeClass(admin,{operation:"move",proposal:id,...raw})); }
    finally { await owner.query("DROP TRIGGER fail_proposal_audit ON audit_event"); await owner.query("DROP FUNCTION fail_proposal_audit()"); }
    assert.equal((await classProposals(admin,session))[0].status,"pending");
    assert.equal((await sessionDetail(faculty,session))!.row.start.getTime(),original);
    await changeClass(admin,{operation:"move",proposal:id,...raw});
    assert.equal((await classProposals(faculty,session))[0].status,"approved");
    assert.notEqual((await sessionDetail(faculty,session))!.row.start.getTime(),original);
    await assert.rejects(changeClass(admin,{operation:"move",proposal:id,...raw}));
    const rejected=await proposeClassChange(faculty,{...raw,revision:2,start:day+"T05:00",end:day+"T05:30"});
    await assert.rejects(rejectClassProposal(faculty,{id:rejected,reason:"No"}));
    await rejectClassProposal(admin,{id:rejected,reason:"Keep the approved schedule"});
    assert.equal((await classProposals(faculty,session))[0].status,"rejected");
  }finally{
    if(conflict)await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2",[f.institution,conflict]);
    if(session){await owner.query("DELETE FROM class_change_proposal WHERE institution_id=$1 AND session_id=$2",[f.institution,session]);await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2",[f.institution,session]);}
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2",[f.institution,room]);
  }
});
