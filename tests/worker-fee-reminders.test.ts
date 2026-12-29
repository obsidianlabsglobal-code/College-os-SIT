import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { notifications } from "../lib/automation";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// AD-013 (db/971): fee due reminders are written by the worker role through fee_due_reminder_scan(). Runs the scan as
// nexus_worker itself: approved, unpaid fees get one reminder three days ahead and one on the day; paid, declined, proposed,
// far-off and overdue fees get none; a member who muted fee reminders gets none; one who left gets none; status only.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const id = new Map<string, string>();
const tag = randomUUID().slice(0, 6).toUpperCase();
const fees: Record<string, string> = {};
const imports: string[] = [];
let today = "";

async function fee(name: string, who: string, dueIn: number, state: "approved" | "proposed" | "declined" = "approved", institution = f.institution) {
  const row = randomUUID();
  fees[name] = row;
  await owner.query(`INSERT INTO fee_record (institution_id,id,student_id,code,label,amount_paise,due_on,state,recorded_by,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$3,$4,$5,500000,$6::date+$7::int,$8,$9,CASE WHEN $8<>'proposed' THEN $10 END,CASE WHEN $8<>'proposed' THEN now() END,CASE WHEN $8<>'proposed' THEN 'Fictional' END)`,
  [institution, row, id.get(who), `${name.toUpperCase()}-${tag}`, `Fictional ${name} fee`, today, dueIn, state, id.get("admin"), id.get("principal")]);
}
const reminders = async (name: string) => (await owner.query<{ stage: string }>("SELECT stage FROM fee_due_reminder WHERE fee_record_id=$1 ORDER BY stage", [fees[name]])).rows.map(r => r.stage);
const scan = async () => (await worker.query<{ sent: number }>("SELECT public.fee_due_reminder_scan() AS sent")).rows[0].sent;

before(async () => {
  for (const alias of ["student", "outsider", "admin", "principal", "tenant", "replacement"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  today = (await owner.query<{ d: string }>("SELECT to_char((now() AT TIME ZONE timezone)::date,'YYYY-MM-DD') AS d FROM institution WHERE id=$1", [f.institution])).rows[0].d;
  await fee("soon", "student", 2); await fee("today", "student", 0); await fee("later", "student", 10); await fee("overdue", "student", -1);
  await fee("paid", "student", 1); await fee("proposed", "student", 1, "proposed"); await fee("declined", "student", 1, "declined");
  await fee("muted", "outsider", 0);
  // Fully reconciled through a matched import line, so it is paid and needs no reminder.
  const batch = randomUUID();
  imports.push(batch);
  await owner.query("INSERT INTO fee_import (institution_id,id,file_name,line_count,imported_by) VALUES ($1,$2,'fictional.csv',1,$3)", [f.institution, batch, id.get("admin")]);
  await owner.query(`INSERT INTO fee_import_line (institution_id,import_id,line,transaction_ref,usn,fee_code,amount_paise,paid_on,student_id,fee_record_id,result)
    VALUES ($1,$2,2,$3,'FICT000001',$4,500000,$5::date,$6,$7,'matched')`, [f.institution, batch, `TX-${tag}`, `PAID-${tag}`, today, id.get("student"), fees.paid]);
  await owner.query(`INSERT INTO account_preference (institution_id,account_id,muted_kinds) VALUES ($1,$2,'{fee}')
    ON CONFLICT (institution_id,account_id) DO UPDATE SET muted_kinds=array_append(account_preference.muted_kinds,'fee')`, [f.institution, id.get("outsider")]);
  await owner.query(`INSERT INTO account_preference (institution_id,account_id,muted_push_kinds) VALUES ($1,$2,'{fee}')
    ON CONFLICT (institution_id,account_id) DO UPDATE SET muted_push_kinds=array_append(array_remove(account_preference.muted_push_kinds,'fee'),'fee')`, [f.institution, id.get("student")]);
});

after(async () => {
  try {
    const ids = Object.values(fees);
    await owner.query("UPDATE account_preference SET muted_kinds=array_remove(muted_kinds,'fee'),muted_push_kinds=array_remove(muted_push_kinds,'fee') WHERE account_id=ANY($1)",
      [[id.get("outsider"), id.get("student")]]);
    await owner.query("DELETE FROM notification WHERE kind='fee' AND entity_id=ANY($1::uuid[])", [ids]);
    await owner.query("DELETE FROM push_message WHERE kind='fee' AND account_id=ANY($1) AND body LIKE '%' || $2 || '%'", [[id.get("student"), id.get("outsider"), id.get("tenant")], "Fictional"]);
    await owner.query("DELETE FROM fee_due_reminder WHERE fee_record_id=ANY($1::uuid[])", [ids]);
    await owner.query("DELETE FROM fee_import_line WHERE import_id=ANY($1::uuid[])", [imports]);
    await owner.query("DELETE FROM fee_import WHERE id=ANY($1::uuid[])", [imports]);
    await owner.query("DELETE FROM fee_record WHERE id=ANY($1::uuid[])", [ids]);
  } finally {
    await Promise.all([owner.end(), worker.end(), db.end()]);
  }
});

test("the worker role reminds once before and once on the due date, for approved unpaid fees only", async () => {
  assert.ok(process.env.WORKER_DATABASE_URL, "Set WORKER_DATABASE_URL for the nexus_worker role.");
  assert.ok(await scan() >= 2);
  assert.deepEqual(await reminders("soon"), ["before"]);
  assert.deepEqual(await reminders("today"), ["due"]);
  for (const name of ["later", "overdue", "paid", "proposed", "declined"]) assert.deepEqual(await reminders(name), [], `${name}: no reminder`);
  assert.deepEqual(await reminders("muted"), [], "a member who muted fee reminders gets none");
  assert.equal(await scan(), 0, "a second run in the same state sends nothing");

  const { rows } = await owner.query<{ entity_id: string; title: string }>("SELECT entity_id,title FROM notification WHERE kind='fee' AND entity_id=ANY($1::uuid[]) ORDER BY title",
    [[fees.soon, fees.today]]);
  assert.equal(rows.length, 2);
  assert.ok(rows.some(r => r.title.startsWith("Fictional soon fee is due in 2 days (")), "plain words with the date");
  assert.ok(rows.some(r => r.title.startsWith("Fictional today fee is due today (")));
  for (const r of rows) {
    assert.match(r.title, /Status: not paid yet\.$/, "status only");
    assert.doesNotMatch(r.title, /https?:|pay now|upi/i, "never a payment link");
  }
  const student: Scope = { institution: f.institution, account: id.get("student")!, role: "student" };
  assert.ok((await notifications(student)).some(n => n.kind === "fee" && n.entity_id === fees.today), "the student sees it in their inbox");
  const { rows: phone } = await owner.query<{ phone_state: string; url: string }>("SELECT phone_state,url FROM push_message WHERE kind='fee' AND account_id=$1 AND body LIKE 'Fictional today fee%'",
    [id.get("student")]);
  assert.deepEqual(phone, [{ phone_state: "muted", url: `/finance?institution=${f.institution}&role=student` }], "phone mute respected; the link opens NEXUS, not a payment page");
  const { rows: [event] } = await owner.query("SELECT action,subject_id,ref FROM audit_event WHERE entity_id=$1", [fees.today]);
  assert.deepEqual(event, { action: "fee.due_reminder", subject_id: id.get("student"), ref: "system" }, "audit is metadata only");
});

test("a student who has left, and other roles' inboxes, get nothing; the worker reads fees only through the function", async () => {
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='student'", [f.institution, id.get("student")]);
  try {
    await fee("left", "student", 0);
    await scan();
    assert.deepEqual(await reminders("left"), [], "ended membership");
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'", [f.institution, id.get("student")]);
  }
  const otherRole: Scope = { institution: f.institution, account: id.get("replacement")!, role: "faculty" };
  assert.ok(!(await notifications(otherRole)).some(n => n.kind === "fee"));
  const otherCollege: Scope = { institution: f.otherInstitution, account: id.get("student")!, role: "student" };
  assert.ok(!(await notifications(otherCollege)).some(n => n.kind === "fee"), "another college reads nothing");
  for (const sql of ["SELECT 1 FROM fee_record LIMIT 0", "SELECT 1 FROM fee_due_reminder LIMIT 0"])
    await assert.rejects(worker.query(sql), (error: { code?: string }) => error.code === "42501");
});
