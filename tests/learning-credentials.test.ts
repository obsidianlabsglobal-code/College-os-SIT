// covers: CR-028
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeCredential, learningCredentials } from "../lib/learning-credentials";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async () => Promise.all([owner.end(),db.end()]));
async function use(alias:string,role:Scope["role"]):Promise<Scope> {
  const {rows:[row]} = await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,institution:fixtures.institution,role};
}

test("credential verification is private, office-scoped and recorded once",async () => {
  const [student,peer,admin,hod] = await Promise.all([use("student","student"),use("outsider","student"),use("admin","admin"),use("hod","hod")]);
  const title = "Fictional electronics credential " + randomUUID().slice(0,8);
  const input = {operation:"credential-submit", title,issuer:"Fictional Electronics Institute",earnedOn:"2020-06-12",source:"https://example.org/credential"};
  try {
    await assert.rejects(async () => changeCredential(student,{...input,source:"http://example.org/credential"}));
    await assert.rejects(async () => changeCredential(student,{...input,earnedOn:"2099-01-20"}), /date/);
    await changeCredential(student,input);
    const pending = (await learningCredentials(student)).find(row => row.title === title)!;
    assert.equal(pending.decision,null);
    assert.ok((await learningCredentials(admin)).some(row => row.id === pending.id));
    assert.ok(!(await learningCredentials(peer)).some(row => row.id === pending.id));
    const review = {operation:"credential-review",id:pending.id,decision:"verified",reason:"Fictional issuer details matched."};
    await assert.rejects(async () => changeCredential(hod,review), /unavailable/);
    await assert.rejects(async () => changeCredential({...admin,institution:fixtures.otherInstitution},review), /unavailable/);
    const results = await Promise.allSettled([changeCredential(admin,review),changeCredential(admin,review)]);
    assert.equal(results.filter(result => result.status === "fulfilled").length,1);
    assert.equal((await learningCredentials(student)).find(row => row.id === pending.id)?.decision,"verified");
    assert.ok(!(await learningCredentials(admin)).some(row => row.id === pending.id));
    await assert.rejects(async () => changeCredential(peer,{operation:"credential-withdraw",id:pending.id}), /unavailable/);
    await changeCredential(student,{operation:"credential-withdraw",id:pending.id});
    assert.ok(!(await learningCredentials(student)).some(row => row.id === pending.id));
  } finally {
    await owner.query("DELETE FROM learning_credential WHERE institution_id=$1 AND student_id=$2 AND title=$3",[student.institution,student.account,title]);
  }
});
