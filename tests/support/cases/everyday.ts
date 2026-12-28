// Refusal cases for requests, cases, notices, careers, classes and the office's day. They go on with the records of the main table.
import { randomUUID } from "node:crypto";
import { fixtures as f } from "../../../scripts/fixtures";
import { day, newest, on, type Case, type World } from "../action-cases";

const adoption = on("actions/adoption.ts#adoptionAction"), rule = on("actions/approvals.ts#approvalRuleAction"), automation = on("actions/automation.ts#automation"),
  career = on("actions/careers.ts#careersAction"), problem = on("actions/cases.ts#caseAction"), catalog = on("actions/catalog.ts#catalog"), change = on("actions/class-changes.ts#classChangeAction"),
  subject = on("actions/class-subjects.ts#classSubjectAction"), office = on("actions/connected.ts#connected");
const stay = async () => undefined;
const job = (status: string) => async ({ q, id, who }: World) => {
  const [{ id: event }] = await q<{ id: string }>("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$3,$2,'refusal.test') RETURNING id", [f.institution, randomUUID(), who.admin.id]);
  id.job = String((await q<{ id: string }>("INSERT INTO job (institution_id,event_id,rule_key,status) SELECT $1,$2,key,$3 FROM automation_rule ORDER BY key LIMIT 1 RETURNING id", [f.institution, event, status]))[0].id);
};
/** A repair case in a wanted state, taken by the admin. */
const aCase = (key: string, kind: string, state: string, assignee: string | null, reporter = "student") => async ({ q, id, who }: World) => {
  id[key] = randomUUID();
  await q("INSERT INTO case_record (institution_id,id,kind,subject_id,opened_by,assigned_to,assigned_at,title,body,state,closed_at,outcome,department_id) VALUES ($1,$2,$3,$4,$4,$5,CASE WHEN $5::text IS NOT NULL THEN now() END,'Refusal case','Words',$6,CASE WHEN $6 IN ('resolved','declined') THEN now() END,CASE WHEN $6 IN ('resolved','declined') THEN 'Done' END,NULL)",
    [f.institution, id[key], kind, who[reporter].id, assignee ? who[assignee].id : null, state]);
};

export const everydayCases: Case[] = [
  // Starting with the app
  adoption("decide", "admin", ({ who }) => ({ area: "fees", choice: "overlay", system: "Old ledger", owner: who.principal.id, reason: "One term first" }), { keep: newest("adoption_decision", "adoption") }),
  adoption("confirm", "principal", ({ id }) => ({ decision: id.adoption }), { redirects: true }),
  adoption("session", "admin", ({ who }) => ({ topic: "Taking attendance", day: day(-1), runBy: "The office", members: [who.faculty.id] }), { keep: newest("training_session", "training2") }),
  adoption("attendance", "admin", ({ id, who }) => ({ session: id.training2, member: who.faculty.id, attendance: "attended" })),
  rule("rule-revoke", "principal", ({ id }) => ({ rule: id.rule }), { others: ["hod"], first: async world => {
    await world.send("actions/approvals.ts#approvalRuleAction", "principal", "principal", { operation: "rule-grant", kind: "policy", delegate: world.who.faculty.id, days: "10", reason: "Travel" });
    await newest("approval_rule", "rule")(world);
  } }),
  // Automatic work and alerts
  automation("rule-state", "admin", async ({ q }) => ({ rule: (await q<{ key: string }>("SELECT key FROM automation_rule ORDER BY key LIMIT 1"))[0].key, state: "paused" }), { makes: true }),
  automation("retry-job", "admin", ({ id }) => ({ id: id.job }), { first: job("dead") }),
  automation("cancel-job", "admin", ({ id }) => ({ id: id.job }), { first: job("queued") }),
  automation("read-notification", "student", ({ id }) => ({ id: id.alert }), { others: ["student2"], first: async ({ q, id, who }) => {
    const [{ id: event }] = await q<{ id: string }>("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$3,$2,'refusal.alert') RETURNING id", [f.institution, randomUUID(), who.admin.id]);
    [{ id: id.alert }] = await q<{ id: string }>("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,'account',$4,'Read me') RETURNING id", [f.institution, who.student.id, event, randomUUID()]);
  } }),
  // Careers
  career("material-add", "student", ({ id }) => ({ listing: id.listing, materialLabel: "Portfolio" }), { others: ["student2"], first: async ({ send, id }) => { await send("actions/careers.ts#careersAction", "student", "student", { operation: "track", listing: id.listing }); }, keep: newest("application_material", "paper") }),
  career("material-mark", "student", ({ id }) => ({ listing: id.listing, material: id.paper, done: "true" }), { others: ["student2"] }),
  career("material-remove", "student", ({ id }) => ({ listing: id.listing, material: id.paper }), { others: ["student2"], keep: stay }),
  career("draft", "student", ({ id }) => ({ listing: id.listing, statement: "I would like to join." }), { others: ["student2"] }),
  career("submit", "student", ({ id }) => ({ listing: id.listing, statement: "I would like to join." }), { others: ["student2"], keep: async ({ q, id }) => { await q("UPDATE opportunity_listing SET deadline=now()-interval '1 hour' WHERE id=$1", [id.listing]); } }),
  career("withdraw", "student", ({ id }) => ({ listing: id.listing }), { others: ["student2"] }),
  career("credential-submit", "student", { title: "Soldering basics", issuer: "Fictional Institute", earnedOn: day(-40), source: "https://example.com/proof" }, { makes: true, keep: newest("learning_credential", "credential") }),
  career("credential-review", "admin", ({ id }) => ({ credential: id.credential, decision: "verified", reason: "Seen" })),
  career("credential-withdraw", "student", ({ id }) => ({ credential: id.credential }), { others: ["student2"] }),
  career("skill-link", "student", ({ id }) => ({ target: id.skill, evidence: `certificate|${id.certificate}` }), { others: ["student2"], first: async world => {
    if (!(await world.q("SELECT 1 FROM career_skill_target WHERE id=$1", [world.id.skill])).length) { await world.send("actions/careers.ts#careersAction", "student", "student", { operation: "skill-add", skill: "Welding" }); await newest("career_skill_target", "skill")(world); }
  } }),
  career("resume-save", "student", { body: "My summary", revision: "0" }, { makes: true, keep: stay }),
  career("resume-review-request", "student", ({ who }) => ({ reviewer: who.faculty.id }), { others: ["student2"], first: async ({ q, who }) => {
    await q("INSERT INTO mentor_assignment (institution_id,student_id,mentor_id,assigned_by) SELECT $1,$2,$3,$4 WHERE NOT EXISTS (SELECT 1 FROM mentor_assignment WHERE student_id=$2 AND mentor_id=$3 AND ended_at IS NULL)", [f.institution, who.student.id, who.faculty.id, who.hod.id]);
  }, keep: newest("resume_review", "resumeReview") }),
  career("resume-review-comment", "faculty", ({ id }) => ({ review: id.resumeReview, comment: "Lead with the project" }), { others: ["faculty2"] }),
  career("resume-review-withdraw", "student", ({ id }) => ({ review: id.resumeReview }), { others: ["student2"] }),
  career("skill-map-add", "admin", () => ({ skill: "Circuits", record: `course|${f.course}` }), { makes: true, keep: newest("career_skill_map", "skillMap") }),
  career("skill-map-remove", "admin", ({ id }) => ({ map: id.skillMap })),
  career("graduate-add", "admin", ({ who }) => ({ student: who.student.id, year: "2026" }), { keep: stay }),
  career("graduate-outcome", "admin", ({ who }) => ({ student: who.student.id, kind: "placement", evidence: "Offer letter" }), { keep: newest("graduate_outcome", "graduate") }),
  career("graduate-retract", "admin", ({ id }) => ({ outcome: id.graduate })),
  { ...on("opportunities/actions.ts#opportunityAction")("withdraw", "admin", ({ id }) => ({ id: id.listing, reason: "Filled" })) },
  // Cases and letters
  problem("letter", "student", { type: "leave", recipient: "principal", from: day(1), through: day(2), reason: "Family function" }, { also: ["faculty", "hod", "transport", "driver"], makes: true, keep: newest("case_record", "letter", "kind='letter'") }),
  problem("take-back", "student", ({ id }) => ({ case: id.letter }), { others: ["student2"], redirects: true }),
  problem("assign", "admin", ({ id, who }) => ({ case: id.repair, assignee: who.admin2.id }), { first: aCase("repair", "facility", "open", null) }),
  problem("start", "admin2", ({ id }) => ({ case: id.repair }), { others: ["admin"], first: aCase("repair", "facility", "open", "admin2") }),
  problem("note", "admin2", ({ id }) => ({ case: id.repair, body: "Ordered a lamp" }), { others: ["faculty"], first: aCase("repair", "facility", "in_progress", "admin2") }),
  problem("close", "admin2", ({ id }) => ({ case: id.repair, outcome: "resolved", reason: "New lamp" }), { others: ["admin"] }),
  problem("reopen", "student", ({ id }) => ({ case: id.closedCase, reason: "It broke again" }), { others: ["student2"], first: aCase("closedCase", "facility", "resolved", "admin2") }),
  problem("confirm", "student", ({ id }) => ({ case: id.closedCase }), { others: ["student2"] }),
  problem("support", "student", ({ id }) => ({ case: id.issue }), { first: aCase("issue", "representation", "open", null, "student2") }),
  problem("decide-window", "principal", { decision: "approved", revision: "1" }, { makes: true, first: async ({ send, q }) => {
    await send("actions/cases.ts#caseAction", "admin", "admin", { operation: "propose-window", hours: "48", reason: "Faster answers" });
    await q("UPDATE incident_response_policy SET revision=1 WHERE institution_id=$1", [f.institution]);
  } }),
  // Requests to the office and notices
  office("assign-request", "admin", ({ id, who }) => ({ id: id.request, assignee: who.admin2.id })),
  office("desk-add", "admin", ({ who }) => ({ desk: "library", account: who.admin2.id }), { keep: newest("service_desk_member", "deskMember") }),
  office("desk-remove", "admin", ({ id }) => ({ id: id.deskMember })),
  office("desk-route", "admin", { category: "enrollment_letter", desk: "library" }, { makes: true }),
  office("reroute-request", "admin", ({ id }) => ({ id: id.request, desk: "library" })),
  office("take-back-request", "student", ({ id }) => ({ id: id.request }), { others: ["student2"] }),
  office("publish-notice", "admin", ({ id }) => ({ id: id.notice }), { others: ["admin2"], first: async world => {
    await world.send("actions/connected.ts#connected", "admin", "admin", { operation: "draft-notice", audience: "college", title: "Water off", body: "Two hours", "draft-only": "on" });
    await newest("notice", "notice", "published_at IS NULL")(world);
  }, keep: stay }),
  office("withdraw-notice", "admin", ({ id }) => ({ id: id.notice })),
  // The catalogue, subjects and changed classes
  catalog("section", "admin", { name: "Refusal B" }, { makes: true, keep: newest("section", "section2", "name='Refusal B'") }),
  catalog("offering", "admin", ({ id }) => ({ course: f.course, section: id.section2, term: f.term }), { keep: newest("offering", "offering2") }),
  catalog("end-roster", "admin", ({ who }) => ({ offering: f.offering, account: who.student3.id, "roster-role": "student" }), {}),
  { ...on("actions/catalog-retirement.ts#catalogRetirementAction")("restore", "admin", { target: `course|${f.otherDepartment}`, reason: "Taught again" }), makes: true, first: async ({ send }) => {
    await send("actions/catalog-retirement.ts#catalogRetirementAction", "admin", "admin", { operation: "retire", target: `course|${f.otherDepartment}`, reason: "No longer taught" });
  } },
  subject("add", "hod", { section: f.section, name: "Refusal Signals", code: "EC777" }, { makes: true, also: ["admin"], keep: newest("offering", "offering3") }),
  subject("teachers", "hod", ({ who, id }) => ({ offering: id.offering3, teacher: [who.faculty2.id] }), { also: ["admin"], others: ["hod2"] }),
  subject("retire", "hod", ({ id }) => ({ offering: id.offering3 }), { also: ["admin"], others: ["hod2"], keep: stay }),
  subject("restore", "hod", ({ id }) => ({ offering: id.offering3 }), { also: ["admin"], others: ["hod2"] }),
  change("class-change", "admin", ({ id }) => ({ request: id.classChange, decision: "rejected", reason: "Room is taken" }), { first: async world => {
    const [{ revision }] = await world.q<{ revision: number }>("SELECT revision FROM class_session WHERE id=$1", [world.id.session]);
    world.id.classChange = randomUUID();
    await world.q("INSERT INTO class_change_request (institution_id,id,session_id,session_revision,requested_by,starts_local,ends_local,reason) VALUES ($1,$2,$3,$4,$5,$6::timestamp,$7::timestamp,'Seminar')", [f.institution, world.id.classChange, world.id.session, revision, world.who.faculty.id, `${day(7)}T14:00`, `${day(7)}T15:00`]);
  } }),
  change("duty-change", "admin", ({ id }) => ({ request: id.dutyChange, decision: "rejected", reason: "Nobody is free" }), { first: async ({ q, id, who }) => {
    id.sitting = randomUUID(); id.dutyChange = randomUUID();
    await q("INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at) VALUES ($1,$2,$3,$4,'internal','Refusal test',tstzrange(now()+interval '9 days',now()+interval '9 days 1 hour'),$5,$6,'published',$7,now())",
      [f.institution, id.sitting, f.offering, f.section, id.room, who.faculty.id, who.admin.id]);
    await q("INSERT INTO exam_duty_request (institution_id,id,sitting_id,sitting_revision,requested_by,kind,swap_with,reason) SELECT $1,$2,id,revision,$4,'swap',$5,'Travel' FROM exam_sitting WHERE id=$3", [f.institution, id.dutyChange, id.sitting, who.faculty.id, who.faculty2.id]);
  } }),
];
