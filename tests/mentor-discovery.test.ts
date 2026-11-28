// covers: CR-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeMentorDiscovery, mentorDiscovery } from "../lib/mentor-discovery";
import { demoEmail, fixtures } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async () => { await Promise.all([owner.end(),db.end()]); });

test("opt-in, office review and private contact enforce current membership, tenant and ownership", async () => {
  for (const url of [process.env.DATABASE_URL,process.env.MIGRATION_DATABASE_URL]) {
    assert.ok(url && ["127.0.0.1","localhost"].includes(new URL(url).hostname));
  }
  const actor = async (alias:string, role:Scope["role"], institution:string=fixtures.institution) => {
    const {rows:[user]} = await owner.query('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
    return {account:user.id,role,institution};
  };
  const [faculty,student,office,other,tenant] = await Promise.all([
    actor("faculty","faculty"),actor("student","student"),actor("admin","admin"),
    actor("replacement","faculty"),actor("tenant","student",fixtures.otherInstitution),
  ]);
  const offer = {operation:"offer",expertise:"Fictional robotics mentoring"};
  const approve = {operation:"approve",faculty:faculty.account,revision:1};
  const request = {operation:"request",faculty:faculty.account,message:"Could we discuss robot localization?"};
  const tableArgs = [faculty.institution,faculty.account];
  try {
    await assert.rejects(async () => changeMentorDiscovery(student,offer),/unavailable/);
    await changeMentorDiscovery(faculty,offer);
    assert.deepEqual((await mentorDiscovery(student)).listings,[]);
    await assert.rejects(async () => changeMentorDiscovery(student,request),/unavailable/);
    await changeMentorDiscovery(faculty,{...offer,expertise:"Fictional robot localization"});
    await assert.rejects(async () => changeMentorDiscovery(office,approve),/changed/);
    await assert.rejects(async () => changeMentorDiscovery(faculty,{...approve,revision:2}),/unavailable/);
    await changeMentorDiscovery(office,{...approve,revision:2});
    assert.equal((await mentorDiscovery(student)).listings[0].expertise,"Fictional robot localization");
    assert.deepEqual((await mentorDiscovery(tenant)).listings,[]);
    await assert.rejects(async () => changeMentorDiscovery(tenant,request),/unavailable/);
    const results = await Promise.allSettled([changeMentorDiscovery(student,request),changeMentorDiscovery(student,request)]);
    assert.equal(results.filter(result=>result.status==="fulfilled").length,1);
    const [item] = (await mentorDiscovery(faculty)).requests;
    assert.equal(item.state,"pending");
    assert.deepEqual((await mentorDiscovery(other)).requests,[]);
    assert.deepEqual((await mentorDiscovery(office)).requests,[]);
    const decide = {operation:"decide",request:item.id,decision:"accepted"};
    await assert.rejects(async () => changeMentorDiscovery(other,decide),/unavailable/);
    await changeMentorDiscovery(faculty,decide);
    await assert.rejects(async () => changeMentorDiscovery(faculty,decide),/changed/);
    assert.equal((await mentorDiscovery(student)).requests[0].state,"accepted");
    await changeMentorDiscovery(faculty,{operation:"withdraw"});
    assert.deepEqual((await mentorDiscovery(student)).listings,[]);
    await assert.rejects(async () => changeMentorDiscovery(student,request),/unavailable/);
  } finally {
    await owner.query("DELETE FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2",tableArgs);
    await owner.query("DELETE FROM mentor_listing WHERE institution_id=$1 AND faculty_id=$2",tableArgs);
  }
});
