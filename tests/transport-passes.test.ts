import "../scripts/environment";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {after,test} from "node:test";
import {Pool} from "pg";
import {db} from "../lib/db";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportPass,officeTransportPasses,riderTransportPass} from "../lib/transport/passes";
import {demoEmail,fixtures as f} from "../scripts/fixtures";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([owner.end(),db.end()]);});

// covers: TO-008
test("only the assigned college's transport office issues and revokes a pass, with one scoped audit event per change",async()=>{
  const gate=await grantFakeTransportOffice(owner);
  const office={institution:f.institution,account:gate.account,role:"transport"} as const;
  const code=`PASS-${randomUUID().slice(0,8)}`,title=`Fictional pass route ${code}`;
  const {rows:[rider]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("student")]);
  const student={institution:f.institution,account:rider.id,role:"student"} as const;
  const otherOffice={...office,institution:f.otherInstitution};
  let addedOtherOffice=false, pass:string|undefined;
  const readAudit=async()=>(await owner.query(`
     SELECT institution_id, actor_id, subject_id, entity_id, action
     FROM audit_event WHERE entity_id=$1 ORDER BY id`,[pass])).rows;
  try {
    const grant=await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'transport') ON CONFLICT DO NOTHING",[f.otherInstitution,office.account]);
    addedOtherOffice=Boolean(grant.rowCount);
    const route=await changeTransportCatalog(office,{operation:"create-route",code,title,direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:[
      {label:"Fictional Grove",lat:12.31,lon:76.60,offset:0},{label:"Fictional Campus",lat:12.32,lon:76.62,offset:10},
    ]});
    const stop=(await transportCatalog(student))?.routes.find(r=>r.id===route)?.stops[0];
    assert.ok(stop);
    await changeTransportCatalog(student,{operation:"student-choice",route,stop:stop.id});
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Kolkata"}).format(new Date());
    const issue={operation:"issue-pass",student:student.account,from:today,to:today};
    await assert.rejects(changeTransportPass(student,issue));
    await assert.rejects(changeTransportPass(otherOffice,issue));
    assert.equal(await riderTransportPass(student),null);
    pass=await changeTransportPass(office,issue);
    const issued={institution_id:f.institution,actor_id:office.account,subject_id:student.account,entity_id:pass,action:"transport.pass_issued"};
    assert.deepEqual(await readAudit(),[issued]);
    assert.equal((await riderTransportPass(student))?.status,"valid");
    assert.equal((await officeTransportPasses(otherOffice)).passes.some(p=>p.id===pass),false);
    assert.equal((await officeTransportPasses(office)).passes.some(p=>p.id===pass),true);
    await assert.rejects(changeTransportPass(office,issue));
    const revoke={operation:"revoke-pass",pass};
    await assert.rejects(changeTransportPass(student,revoke));
    await assert.rejects(changeTransportPass(otherOffice,revoke));
    assert.deepEqual(await readAudit(),[issued]);
    assert.equal((await riderTransportPass(student))?.status,"valid");
    await changeTransportPass(office,revoke);
    await assert.rejects(changeTransportPass(office,revoke));
    assert.equal((await riderTransportPass(student))?.status,"revoked");
    assert.deepEqual(await readAudit(),[issued,{...issued,action:"transport.pass_revoked"}]);
  } finally {
    if(pass) {
      await owner.query("DELETE FROM audit_event WHERE entity_id=$1 AND institution_id=$2",[pass,f.institution]);
      await owner.query("DELETE FROM transport_pass WHERE id=$1 AND institution_id=$2",[pass,f.institution]);
    }
    if(addedOtherOffice)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'",[f.otherInstitution,office.account]);
    await clearTransportFixture(owner,[code],[],gate);
  }
});
