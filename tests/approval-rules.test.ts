// covers: AD-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { approvalKindLabel, approvalRules, delegatedQueue, grantApprovalRule, revokeApprovalRule, ruleOptions } from "../lib/approval-rules";
import { coursePlan, decidePlan, savePlan, submitPlan } from "../lib/course-delivery";
import { decidePolicy, draftPolicy, publishedPolicies } from "../lib/policies";
import { advanceRequest, purchaseRequests, recordProposal, requestPurchase } from "../lib/procurement";
import { advanceApplication, applyForScholarship, changeScheme, scholarshipApplications } from "../lib/scholarships";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
let section = "", offering = "";
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const audited = async (entity: string, action: string) =>
  Number((await owner.query("SELECT count(*) FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action=$3", [i, entity, action])).rows[0].count);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  section = (await owner.query<{ id: string }>("INSERT INTO section (institution_id,name) VALUES ($1,$2) RETURNING id", [i, `Delegated plan section ${tag}`])).rows[0].id;
  offering = (await owner.query<{ id: string }>("INSERT INTO offering (institution_id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4) RETURNING id",
    [i, fixtures.course, section, fixtures.term])).rows[0].id;
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, offering, as.get("faculty")!.account]);
});
after(async () => {
  const schemes = (await owner.query("SELECT id FROM scholarship_scheme WHERE institution_id=$1 AND name LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  const apps = (await owner.query("SELECT id FROM scholarship_application WHERE institution_id=$1 AND scheme_id=ANY($2)", [i, schemes])).rows.map(r => r.id);
  const requests = (await owner.query("SELECT id FROM procurement_request WHERE institution_id=$1 AND item LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, [...schemes, ...apps, ...requests]]);
  const rules = (await owner.query("SELECT id FROM approval_rule WHERE institution_id=$1 AND reason LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM delegated_decision WHERE institution_id=$1 AND rule_id=ANY($2)", [i, rules]);
  await owner.query("DELETE FROM approval_rule WHERE institution_id=$1 AND id=ANY($2)", [i, rules]);
  await owner.query("DELETE FROM scholarship_application WHERE institution_id=$1 AND id=ANY($2)", [i, apps]);
  await owner.query("DELETE FROM scholarship_scheme WHERE institution_id=$1 AND id=ANY($2)", [i, schemes]);
  await owner.query("UPDATE procurement_request SET chosen_proposal=NULL,state='declined' WHERE institution_id=$1 AND id=ANY($2) AND chosen_proposal IS NOT NULL", [i, requests]);
  await owner.query("DELETE FROM procurement_proposal WHERE institution_id=$1 AND request_id=ANY($2)", [i, requests]);
  await owner.query("DELETE FROM procurement_request WHERE institution_id=$1 AND id=ANY($2)", [i, requests]);
  const policies = (await owner.query("SELECT id FROM policy WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=ANY($2)", [i, policies]);
  await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id=ANY($2)", [i, policies]);
  await owner.query("DELETE FROM course_plan_item WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
  await owner.query("DELETE FROM course_plan WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
  await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, offering]);
  await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [i, section]);
  await Promise.all([db.end(), owner.end()]);
});

test("the principal lends policy decisions to a named head for a period; decisions under it record the rule until it is revoked or expires", async () => {
  const principal = as.get("principal")!, admin = as.get("admin")!, hod = as.get("hod")!, faculty = as.get("faculty")!;
  const draft = (n: number) => draftPolicy(admin, { kind: "general", title: `Lab safety ${n} ${tag}`, audience: "everyone", body: `Wear goggles in lab ${n}.` });
  const first = await draft(1);
  await rejects(() => decidePolicy(hod, { policy: first.policy, version: 1, decision: "approve", reason: "No rule yet" }), /unavailable|out of date|can do this/);
  assert.deepEqual(await delegatedQueue(hod), []);

  // Validation and authority.
  assert.deepEqual((await ruleOptions(principal))!.kinds, ["policy", "scholarship", "procurement"]);
  assert.ok((await ruleOptions(principal))!.people.some(p => p.id === hod.account));
  assert.equal(await ruleOptions(faculty), null);
  await rejects(() => grantApprovalRule(principal, { delegate: as.get("student")!.account, days: 7, reason: `x ${tag}` }), /department head or faculty member/);
  await rejects(() => grantApprovalRule(principal, { delegate: principal.account, days: 7, reason: `x ${tag}` }), /unavailable|out of date|can do this/);
  await rejects(() => grantApprovalRule(principal, { delegate: hod.account, days: 0, reason: `x ${tag}` }));
  await rejects(() => grantApprovalRule(principal, { delegate: hod.account, days: 7, reason: " " }));
  await rejects(() => grantApprovalRule(admin, { delegate: hod.account, days: 7, reason: `x ${tag}` }), /unavailable|out of date|can do this/);
  await rejects(() => grantApprovalRule(faculty, { delegate: hod.account, days: 7, reason: `x ${tag}` }), /unavailable|out of date|can do this/);
  await rejects(() => grantApprovalRule({ ...principal, institution: fixtures.otherInstitution }, { delegate: hod.account, days: 7, reason: `x ${tag}` }), /unavailable|out of date|can do this/);

  const rule = await grantApprovalRule(principal, { delegate: hod.account, days: 7, reason: `Principal on leave ${tag}` });
  assert.equal(await audited(rule, "approval_rule.granted"), 1);
  await rejects(() => grantApprovalRule(principal, { delegate: hod.account, days: 3, reason: `again ${tag}` }), /already holds a live rule/);
  const queue = await delegatedQueue(hod);
  assert.ok(queue.some(q => q.kind === "policy" && q.subject === first.policy && q.revision === 1 && q.by === personas.admin[0]));
  assert.deepEqual(await delegatedQueue(faculty), [], "someone without a rule sees nothing to decide");

  await decidePolicy(hod, { policy: first.policy, version: 1, decision: "approve", reason: "Approved while covering" });
  assert.ok((await publishedPolicies(faculty)).some(p => p.id === first.policy && p.version === 1), "the delegate's approval publishes the policy");
  const { rows: [recorded] } = await owner.query("SELECT decided_by FROM policy_version WHERE institution_id=$1 AND policy_id=$2 AND version=1", [i, first.policy]);
  assert.equal(recorded.decided_by, hod.account);
  const { rows: decisions } = await owner.query("SELECT rule_id,subject_id,revision,decision,decided_by FROM delegated_decision WHERE institution_id=$1 AND rule_id=$2", [i, rule]);
  assert.deepEqual(decisions, [{ rule_id: rule, subject_id: first.policy, revision: 1, decision: "approved", decided_by: hod.account }]);
  assert.equal(await audited(rule, "approval_rule.used"), 1);
  await rejects(() => decidePolicy(hod, { policy: first.policy, version: 1, decision: "reject", reason: "Twice" }), /not awaiting a decision/);
  await rejects(() => decidePolicy(faculty, { policy: first.policy, version: 1, decision: "approve", reason: "No rule" }), /unavailable|out of date|can do this/);

  // What each side sees.
  const lent = (await approvalRules(principal)).find(r => r.id === rule)!;
  assert.equal(lent.active, true);
  assert.equal(lent.mine, false);
  assert.equal(lent.delegate, personas.hod[0]);
  assert.equal(approvalKindLabel[lent.kind], "Policy decisions");
  assert.deepEqual(lent.decisions.map(d => [d.subject, d.decision, d.revision]), [[`Lab safety 1 ${tag}`, "approved", 1]]);
  assert.ok((await approvalRules(hod)).some(r => r.id === rule && r.mine && r.active));
  assert.equal((await approvalRules(faculty)).some(r => r.id === rule), false);
  assert.deepEqual(await approvalRules(as.get("student")!), []);

  // A delegate never decides a version they drafted themselves.
  const own = await draft(2);
  await owner.query("UPDATE policy_version SET drafted_by=$3 WHERE institution_id=$1 AND policy_id=$2", [i, own.policy, hod.account]);
  assert.equal((await delegatedQueue(hod)).some(q => q.subject === own.policy), false);
  await rejects(() => decidePolicy(hod, { policy: own.policy, version: 1, decision: "approve", reason: "Own draft" }), /not awaiting a decision/);

  // Revocation stops it; only the principal's authority revokes; revoking twice is refused.
  await rejects(() => revokeApprovalRule(admin, rule), /unavailable|out of date|can do this/);
  await rejects(() => revokeApprovalRule(hod, rule), /not active/);
  await revokeApprovalRule(principal, rule);
  assert.equal(await audited(rule, "approval_rule.revoked"), 1);
  await rejects(() => revokeApprovalRule(principal, rule), /not active/);
  const second = await draft(3);
  await rejects(() => decidePolicy(hod, { policy: second.policy, version: 1, decision: "approve", reason: "After revocation" }), /unavailable|out of date|can do this/);
  assert.deepEqual(await delegatedQueue(hod), []);
  assert.equal((await approvalRules(principal)).find(r => r.id === rule)!.active, false);

  // Expiry stops it too.
  const short = await grantApprovalRule(principal, { delegate: hod.account, days: 1, reason: `Short cover ${tag}` });
  await owner.query("UPDATE approval_rule SET starts_at=now()-interval '2 days',expires_at=now()-interval '1 second' WHERE institution_id=$1 AND id=$2", [i, short]);
  await rejects(() => decidePolicy(hod, { policy: second.policy, version: 1, decision: "approve", reason: "After expiry" }), /unavailable|out of date|can do this/);
  await rejects(() => revokeApprovalRule(principal, short), /not active/);
  await decidePolicy(principal, { policy: second.policy, version: 1, decision: "reject", reason: "Principal decides directly" });
  assert.equal(Number((await owner.query("SELECT count(*) FROM delegated_decision WHERE institution_id=$1 AND subject_id=$2", [i, second.policy])).rows[0].count), 0,
    "a direct decision by the principal records no rule");
});

test("a department head lends course-plan decisions for their department; the delegate never decides a course they teach", async () => {
  const hod = as.get("hod")!, faculty = as.get("faculty")!, deputy = as.get("replacement")!, principal = as.get("principal")!;
  await savePlan(faculty, { offering, topics: ["Ohm's law", "Kirchhoff's laws"] });
  await submitPlan(faculty, offering);
  await rejects(() => decidePlan(deputy, { offering, decision: "approve", reason: "No rule" }), /unavailable|out of date|can do this/);

  const options = (await ruleOptions(hod))!;
  assert.deepEqual(options.kinds, ["course_plan"]);
  assert.deepEqual(options.departments.map(d => d.id), [fixtures.department]);
  assert.equal(options.people.some(p => p.id === hod.account), false);
  await rejects(() => grantApprovalRule(hod, { delegate: principal.account, days: 5, reason: `x ${tag}` }), /current faculty member/);
  await rejects(() => grantApprovalRule(hod, { delegate: deputy.account, days: 5, reason: `x ${tag}`, department: fixtures.otherDepartment }), /department you lead/);

  // The teacher of the course may hold a rule but still cannot decide their own plan.
  const teacherRule = await grantApprovalRule(hod, { delegate: faculty.account, days: 5, reason: `Teacher cover ${tag}` });
  assert.equal((await delegatedQueue(faculty)).some(q => q.subject === offering), false);
  await rejects(() => decidePlan(faculty, { offering, decision: "approve", reason: "Own course" }), /unavailable|out of date|can do this/);
  await revokeApprovalRule(hod, teacherRule);

  const rule = await grantApprovalRule(hod, { delegate: deputy.account, days: 5, reason: `Department cover ${tag}` });
  const queued = (await delegatedQueue(deputy)).find(q => q.subject === offering)!;
  assert.equal(queued.kind, "course_plan");
  assert.equal(queued.detail, "Ohm's law; Kirchhoff's laws");
  await rejects(() => decidePlan(deputy, { offering: fixtures.otherDepartmentOffering, decision: "approve", reason: "Other department" }), /unavailable|out of date|can do this/);
  await rejects(() => decidePlan(deputy, { offering, decision: "approve", reason: "" }));
  await decidePlan(deputy, { offering, decision: "return", reason: "Add a lab topic" });
  assert.equal((await coursePlan(faculty, offering))!.state, "returned");
  await savePlan(faculty, { offering, topics: ["Ohm's law", "Kirchhoff's laws", "Lab: series circuits"] });
  await submitPlan(faculty, offering);
  await decidePlan(deputy, { offering, decision: "approve", reason: "Looks complete" });
  const plan = (await coursePlan(faculty, offering))!;
  assert.equal(plan.state, "approved");
  assert.equal(plan.items.length, 3);
  const { rows } = await owner.query("SELECT revision,decision FROM delegated_decision WHERE institution_id=$1 AND rule_id=$2 ORDER BY decided_at", [i, rule]);
  assert.deepEqual(rows, [{ revision: 1, decision: "returned" }, { revision: 2, decision: "approved" }]);
  const lent = (await approvalRules(hod)).find(r => r.id === rule)!;
  assert.equal(lent.department !== null, true);
  assert.deepEqual(lent.decisions.map(d => d.decision), ["approved", "returned"]);
  assert.equal((await approvalRules(principal)).some(r => r.id === rule), false, "the principal does not see a department's course-plan rules");
  await rejects(() => revokeApprovalRule(principal, rule), /not active/);
  await rejects(() => revokeApprovalRule(deputy, rule), /unavailable|out of date|can do this/);
  await rejects(() => revokeApprovalRule({ ...hod, institution: fixtures.otherInstitution }, rule), /unavailable|out of date|can do this/);
  await revokeApprovalRule(hod, rule);
  assert.equal((await approvalRules(deputy)).find(r => r.id === rule)!.active, false);
});

test("a rule stops when the approver who lent it leaves that role", async () => {
  const head = randomUUID(), deputy = as.get("replacement")!;
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [head, `Acting head ${tag}`, `${head}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3)", [i, head, fixtures.department]);
  const acting: Scope = { institution: i, account: head, role: "hod" };
  try {
    const rule = await grantApprovalRule(acting, { delegate: deputy.account, days: 5, reason: `Acting head cover ${tag}` });
    assert.equal((await approvalRules(deputy)).find(r => r.id === rule)!.active, true);
    await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, head]);
    assert.equal((await approvalRules(deputy)).find(r => r.id === rule)!.active, false, "the rule no longer counts once its approver has left");
    await rejects(() => grantApprovalRule(acting, { delegate: deputy.account, days: 5, reason: `again ${tag}` }), /unavailable|out of date|can do this/);
  } finally {
    const rules = (await owner.query("SELECT id FROM approval_rule WHERE institution_id=$1 AND granted_by=$2", [i, head])).rows.map(r => r.id);
    await owner.query("DELETE FROM approval_rule WHERE institution_id=$1 AND id=ANY($2)", [i, rules]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND actor_id=$2", [i, head]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", [i, head]);
    await owner.query('DELETE FROM "user" WHERE id=$1', [head]);
  }
});

test("the principal lends scholarship and purchase decisions; a delegate never decides their own item or one they routed or sent", async () => {
  const principal = as.get("principal")!, admin = as.get("admin")!, hod = as.get("hod")!, faculty = as.get("faculty")!, student = as.get("student")!;
  const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
  await rejects(() => grantApprovalRule(principal, { kind: "course_plan", delegate: hod.account, days: 5, reason: `x ${tag}` }), /unavailable|out of date|can do this/);
  await rejects(() => grantApprovalRule(hod, { kind: "scholarship", delegate: faculty.account, days: 5, reason: `x ${tag}` }), /unavailable|out of date|can do this/);
  await rejects(() => grantApprovalRule(principal, { kind: "scholarship", delegate: student.account, days: 5, reason: `x ${tag}` }), /office member/);
  await rejects(() => grantApprovalRule(principal, { kind: "grants", delegate: hod.account, days: 5, reason: `x ${tag}` }));
  await rejects(() => grantApprovalRule(principal, { kind: "policy", delegate: admin.account, days: 5, reason: `x ${tag}` }), /department head or faculty member/);

  // Scholarships: the office routes two applications; the office member who routed them cannot decide them even under a rule.
  const scheme = await changeScheme(admin, { operation: "post", name: `Merit support ${tag}`, sponsor: "Fictional Education Trust", summary: "Tuition support.",
    min_semester: 1, max_semester: 10, closes_on: date(20) }) as string;
  const application = await applyForScholarship(student, { scheme, statement: "First in my class." }) as string;
  await advanceApplication(admin, { operation: "route", application, note: "Record checked" });
  await rejects(() => advanceApplication(hod, { operation: "decide", application, decision: "awarded", reason: "No rule" }), /unavailable|out of date|can do this/);
  const officeRule = await grantApprovalRule(principal, { kind: "scholarship", delegate: admin.account, days: 5, reason: `Office cover ${tag}` });
  assert.equal((await delegatedQueue(admin)).some(q => q.subject === application), false, "the person who routed it is not offered it");
  await rejects(() => advanceApplication(admin, { operation: "decide", application, decision: "awarded", reason: "Routed it myself" }), /unavailable|out of date|can do this/);
  const hodRule = await grantApprovalRule(principal, { kind: "scholarship", delegate: hod.account, days: 5, reason: `Scholarship cover ${tag}` });
  const offered = (await delegatedQueue(hod)).find(q => q.subject === application)!;
  assert.equal(offered.kind, "scholarship");
  assert.equal(offered.title, `Merit support ${tag} · ${personas.student[0]}`);
  assert.match(offered.detail, /Statement: First in my class\./);
  await rejects(() => advanceApplication(hod, { operation: "decide", application, decision: "maybe", reason: "x" }));
  await advanceApplication(hod, { operation: "decide", application, decision: "awarded", reason: "Strong record" });
  assert.equal((await scholarshipApplications(student)).find(a => a.id === application)!.state, "awarded");
  const { rows: awarded } = await owner.query("SELECT rule_id,decision,decided_by FROM delegated_decision WHERE institution_id=$1 AND subject_id=$2", [i, application]);
  assert.deepEqual(awarded, [{ rule_id: hodRule, decision: "awarded", decided_by: hod.account }]);
  await rejects(() => advanceApplication(hod, { operation: "decide", application, decision: "declined", reason: "Twice" }), /already moved on/);
  assert.deepEqual((await approvalRules(principal)).find(r => r.id === hodRule)!.decisions.map(d => [d.subject, d.decision]),
    [[`Merit support ${tag} · ${personas.student[0]}`, "awarded"]]);
  await revokeApprovalRule(principal, hodRule);
  await revokeApprovalRule(principal, officeRule);

  // Purchases: a head never decides their own request, and the office member who sent a request never decides it.
  const ask = { department: fixtures.department, item: `Bench supplies ${tag}`, quantity: 4, purpose: "Lab benches.", needed_by: date(30) };
  const fromTeacher = await requestPurchase(faculty, ask) as string, fromHead = await requestPurchase(hod, { ...ask, item: `Head's printer ${tag}` }) as string;
  const proposals: Record<string, string> = {};
  for (const request of [fromTeacher, fromHead]) {
    proposals[request] = await recordProposal(admin, { request, vendor: "Fictional Supply", amount: "1200.00", delivery_days: 7 }) as string;
    await recordProposal(admin, { request, vendor: "Fictional Traders", amount: "1350.00", delivery_days: 3 });
    await advanceRequest(admin, { operation: "submit", request, recommendation: "Cheaper and on time" });
  }
  const buyRule = await grantApprovalRule(principal, { kind: "procurement", delegate: hod.account, days: 5, reason: `Purchase cover ${tag}` });
  const buyQueue = await delegatedQueue(hod);
  assert.equal(buyQueue.some(q => q.subject === fromHead), false, "a head is not offered their own request");
  const teacherItem = buyQueue.find(q => q.subject === fromTeacher)!;
  assert.deepEqual(teacherItem.choices.map(c => c.label), ["Fictional Supply · Rs 1200.00 · 7 days", "Fictional Traders · Rs 1350.00 · 3 days"]);
  await rejects(() => advanceRequest(hod, { operation: "authorize", request: fromHead, proposal: proposals[fromHead], reason: "My own" }), /unavailable|out of date|can do this/);
  await rejects(() => advanceRequest(faculty, { operation: "authorize", request: fromTeacher, proposal: proposals[fromTeacher], reason: "No rule" }), /unavailable|out of date|can do this/);
  await advanceRequest(hod, { operation: "authorize", request: fromTeacher, proposal: proposals[fromTeacher], reason: "Lowest price" });
  assert.equal((await purchaseRequests(faculty)).find(r => r.id === fromTeacher)!.state, "authorized");
  const { rows: bought } = await owner.query("SELECT rule_id,decision FROM delegated_decision WHERE institution_id=$1 AND subject_id=$2", [i, fromTeacher]);
  assert.deepEqual(bought, [{ rule_id: buyRule, decision: "authorized" }]);
  const officeBuy = await grantApprovalRule(principal, { kind: "procurement", delegate: admin.account, days: 5, reason: `Office purchase cover ${tag}` });
  await rejects(() => advanceRequest(admin, { operation: "decline", request: fromHead, reason: "Sent it myself" }), /unavailable|out of date|can do this/);
  await revokeApprovalRule(principal, officeBuy);

  // Expiry stops it; the principal still decides directly, with no rule recorded.
  await owner.query("UPDATE approval_rule SET starts_at=now()-interval '6 days',expires_at=now()-interval '1 second' WHERE institution_id=$1 AND id=$2", [i, buyRule]);
  await rejects(() => advanceRequest(hod, { operation: "decline", request: fromHead, reason: "After expiry" }), /unavailable|out of date|can do this/);
  assert.equal((await delegatedQueue(hod)).some(q => q.kind === "procurement"), false);
  await advanceRequest(principal, { operation: "decline", request: fromHead, reason: "Not this year" });
  assert.equal(Number((await owner.query("SELECT count(*) FROM delegated_decision WHERE institution_id=$1 AND subject_id=$2", [i, fromHead])).rows[0].count), 0);
});
