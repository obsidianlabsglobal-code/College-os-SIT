// Refusal cases for staff leave, rooms and equipment, buying and money, plans and agreements, and the office's settings.
import { randomUUID } from "node:crypto";
import { fixtures as f } from "../../../scripts/fixtures";
import { at, day, newest, on, type Case, type World } from "../action-cases";

const leave = on("actions/leave.ts#leaveAction"), appraisal = on("actions/appraisal.ts#appraisalAction"), room = on("actions/operations.ts#operationsAction"), buy = on("actions/procurement.ts#procurementAction"), money = on("actions/finance.ts#financeAction"),
  lead = on("actions/leadership.ts#leadershipAction"), watch = on("actions/oversight.ts#oversightAction"), kit = on("actions/equipment.ts#equipmentAction"), stage = on("actions/productions.ts#productionAction"),
  award = on("actions/scholarships.ts#scholarshipAction"), mentor = on("actions/mentor-discovery.ts#mentorDiscoveryAction"), college = on("actions/institution.ts#institution"), desk = on("actions/desk.ts#deskAction"), keys = on("actions/outside-keys.ts#outsideKeyAction");
const stay = async () => undefined;
/** This financial year, April to March, as "2026-27". */
const year = () => { const [y, m] = day(0).split("-").map(Number), from = m < 4 ? y - 1 : y; return `${from}-${String((from + 1) % 100).padStart(2, "0")}`; };
const act = (world: World, file: string, who: string, role: "student" | "faculty" | "hod" | "admin" | "principal", fields: Record<string, string | string[] | File>) => world.send(file, who, role, fields);
const column = async ({ q, id }: World, table: string, key: string, name = "revision") => String((await q<{ v: unknown }>(`SELECT ${name} AS v FROM ${table} WHERE id=$1`, [id[key]]))[0]?.v);
/** An invoice of its own, moved on by the office and the principal as far as the case needs. */
const bill = (key: string, ...steps: string[]) => async (world: World) => {
  const file = "actions/finance.ts#financeAction", number = `INV-${key.toUpperCase()}`;
  await act(world, file, "admin", "admin", { operation: "invoice-record", vendor: "Fictional Supplies", number, description: "Kits", amount: "9000", invoiceDate: day(-3), due: day(20) });
  await newest("finance_invoice", key)(world);
  for (const step of steps) {
    const expected = await column(world, "finance_invoice", key);
    if (step === "approve" || step === "return") await act(world, file, "principal", "principal", { operation: `invoice-${step}`, invoice: world.id[key], expected, note: "Looked at closely" });
    else await act(world, file, "admin", "admin", { operation: "invoice-pay", invoice: world.id[key], expected, payment: `PAY-${key.toUpperCase()}`, paidOn: day(0) });
  }
};
const billForm = (key: string, more: Record<string, string>) => async (world: World) => ({ invoice: world.id[key], expected: await column(world, "finance_invoice", key), ...more });
/** A request to buy, on its way: asked, with a proposal, recommended, authorised, ordered. */
const purchase = (key: string, upTo: number) => async (world: World) => {
  const file = "actions/procurement.ts#procurementAction";
  await act(world, file, "faculty", "faculty", { operation: "request", department: f.department, item: `Meters ${key}`, quantity: "10", purpose: "Lab", needed_by: day(40) });
  await newest("procurement_request", key)(world);
  if (upTo > 0) { for (const vendor of ["Fictional Supplies", "Other Supplies", "Third Supplies"]) await act(world, file, "admin", "admin", { operation: "proposal", request: world.id[key], vendor, amount: "9000", delivery_days: "10", note: "ok" }); await newest("procurement_proposal", `${key}Offer`)(world); }
  if (upTo > 1) await act(world, file, "admin", "admin", { operation: "submit", request: world.id[key], recommendation: "Go" });
  if (upTo > 2) await act(world, file, "principal", "principal", { operation: "decide", request: world.id[key], choice: world.id[`${key}Offer`], reason: "Fair price" });
  if (upTo > 3) await act(world, file, "admin", "admin", { operation: "order", request: world.id[key], reference: "PO-1", ordered_on: day(0) });
};
const sitting = (key: string, supervisor = false) => async ({ q, id, who }: World) => {
  id[key] = randomUUID();
  await q("INSERT INTO facility_booking (institution_id,id,resource_id,requester_id,supervisor_id,purpose,slot) VALUES ($1,$2,$3,$4,$5,'Club talk',tstzrange(now()+$6::interval,now()+$6::interval+interval '1 hour'))", [f.institution, id[key], id.room, supervisor ? who.student.id : who.faculty.id, supervisor ? who.faculty.id : null, `${20 + Object.keys(id).length} days`]);
};

export const officeCases: Case[] = [
  // A key for other software: made and taken back by the college's own office only.
  keys("make", "admin", { name: "Fictional website" }, { makes: true }),
  keys("take-back", "admin", ({ id }) => ({ id: id.softwareKey }), { first: async world => { await act(world, "actions/outside-keys.ts#outsideKeyAction", "admin", "admin", { operation: "make", name: "Fictional screen" }); await newest("outside_key", "softwareKey")(world); } }),
  // A teacher's yearly appraisal: off until the principal turns it on, then the teacher, the head of their department and the principal in turn
  appraisal("switch", "principal", { on: "yes", revision: "0" }, { makes: true, keep: stay }),
  appraisal("save", "faculty", ({ id }) => ({ year: String(id.year), revision: "0", "word-teaching": "Made up" }), { makes: true, first: async ({ q, id }) => {
    [{ year: id.year }] = await q<{ year: string }>("SELECT (extract(year FROM d)-(extract(month FROM d)<6)::int)::text AS year FROM (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS d) x"); }, keep: async ({ q, id }) => {
    [{ id: id.appraisal }] = await q<{ id: string }>("UPDATE teacher_year SET state='sent',kept='{\"facts\":[],\"past\":[]}',as_on=current_date,sent_at=now() RETURNING id"); } }),
  appraisal("take-back", "faculty", ({ id }) => ({ appraisal: id.appraisal, revision: "1" }), { others: ["faculty2"], keep: async ({ q }) => {
    await q("UPDATE teacher_year SET state='sent',kept='{\"facts\":[],\"past\":[]}',as_on=current_date,sent_at=now()"); } }),
  appraisal("decide", "hod", ({ id }) => ({ appraisal: id.appraisal, revision: "2", decision: "return", comment: "Say more" }), { others: ["hod2"] }),

  // Staff leave
  leave("take-back", "faculty", ({ id }) => ({ leave: id.leave }), { others: ["faculty2"] }),
  leave("absence", "hod", ({ who }) => ({ teacher: who.faculty.id, date: day(1), reason: "Called in sick" }), { others: ["hod2"] }),
  leave("cover", "hod", ({ id, who }) => ({ leave: id.away, session: id.awayClass, substitute: who.faculty2.id }), { others: ["hod2"], redirects: true, first: async ({ q, id, who }) => {
    id.away = randomUUID(); id.awayClass = randomUUID();
    await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty') ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL", [f.institution, f.offering, who.faculty2.id]);
    await q("INSERT INTO staff_leave (institution_id,id,account_id,department_id,kind,starts_on,ends_on,reason,needs_principal,state,requested_by,hod_by,hod_at) VALUES ($1,$2,$3,$4,'Casual leave',$5,$5,'Away',false,'approved',$3,$6,now())", [f.institution, id.away, who.faculty.id, f.department, day(11), who.hod.id]);
    await q("INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,room_id,faculty_id,slot,state,created_by,published_at) VALUES ($1,$2,$2,$3,$8,$4,$5,tstzrange($6::timestamptz,$6::timestamptz+interval '1 hour'),'published',$7,now())", [f.institution, id.awayClass, f.offering, id.room, who.faculty.id, `${at(11, "09:00")}+05:30`, who.admin.id, f.section]);
  }, keep: stay }),
  leave("uncover", "hod", ({ id }) => ({ leave: id.away, session: id.awayClass }), { others: ["hod2"], redirects: true,
    keep: async ({ q, who }) => { await q("UPDATE roster SET ended_at=now() WHERE offering_id=$1 AND account_id=$2 AND role='faculty'", [f.offering, who.faculty2.id]); } }),
  // Rooms, the library and equipment
  room("room-details", "admin", ({ id }) => ({ room: id.room, capacity: "80", type: "classroom" })),
  room("decide", "admin", ({ id }) => ({ booking: id.talk, decision: "approved", reason: "Free" }), { first: sitting("talk") }),
  room("endorse", "faculty", ({ id }) => ({ booking: id.studentTalk, decision: "endorsed", reason: "Good idea" }), { others: ["faculty2"], first: sitting("studentTalk", true) }),
  room("hold", "student3", ({ id }) => ({ book: id.rare }), { also: ["faculty", "hod", "principal", "admin", "transport", "driver"], first: async world => {
    await act(world, "actions/operations.ts#operationsAction", "admin", "admin", { operation: "holding", title: "Rare book", author: "A. Writer", copies: "1" });
    await newest("library_item", "rare", "title='Rare book'")(world);
    await act(world, "actions/operations.ts#operationsAction", "admin", "admin", { operation: "issue", item: `book:${world.id.rare}`, borrower: world.who.student2.id, due: day(10) });
    await newest("custody_loan", "rareLoan")(world);
  }, keep: newest("library_hold", "hold") }),
  room("unhold", "student3", ({ id }) => ({ hold: id.hold }), { others: ["student", "student2"] }),
  room("return", "admin", ({ id }) => ({ loan: id.rareLoan, condition: "good" }), { keep: stay }),
  room("release-hold", "admin", ({ id }) => ({ hold: id.hold, reason: "Book is lost" })),
  room("restore-copy", "admin", ({ id }) => ({ loan: id.rareLoan }), { first: async world => {
    await act(world, "actions/operations.ts#operationsAction", "admin", "admin", { operation: "issue", item: `book:${world.id.book}`, borrower: world.who.student3.id, due: day(10) });
    await newest("custody_loan", "rareLoan")(world);
    await act(world, "actions/operations.ts#operationsAction", "admin", "admin", { operation: "return", loan: world.id.rareLoan, condition: "damaged" });
  } }),
  room("move", "admin", ({ id }) => ({ item: id.scope, location: "Block B", reason: "New lab" })),
  room("lab-policy", "admin", ({ id }) => ({ room: id.room, department: f.department }), { keep: stay }),
  room("lab-verify", "admin", ({ id, who }) => ({ room: id.room, student: who.student.id, validThrough: day(90) }), { keep: stay }),
  room("lab-revoke", "admin", ({ id, who }) => ({ room: id.room, student: who.student.id })),
  room("lab-clear-policy", "admin", ({ id }) => ({ room: id.room }), { keep: stay }),
  kit("endorse", "faculty", ({ id }) => ({ request: id.kitAsk2, decision: "approved", reason: "I will be there" }), { others: ["faculty2"], first: async ({ q, id, who }) => {
    id.bench = randomUUID();
    await q("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Refusal bench','equipment','Block A')", [f.institution, id.bench]);
    for (const [key, asker, helper] of [["kitAsk2", who.student.id, who.faculty.id], ["kitAsk3", who.faculty.id, null]] as const) {
      id[key] = randomUUID();
      await q("INSERT INTO equipment_request (institution_id,id,resource_id,requester_id,supervisor_id,purpose,from_on,to_on) VALUES ($1,$2,$3,$4,$5,'Demo',$6,$7)", [f.institution, id[key], id.bench, asker, helper, day(0), day(key === "kitAsk2" ? 2 : 3)]);
    }
  } }),
  kit("decide", "admin", ({ id }) => ({ request: id.kitAsk3, decision: "approved", reason: "Free" }), { keep: stay }),
  kit("hand-over", "admin", ({ id }) => ({ request: id.kitAsk3 })),
  kit("lifecycle", "admin", ({ id }) => ({ item: id.scope, to: "disposed", reason: "Beyond repair" }), { first: async ({ q, id }) => { await q("UPDATE campus_resource SET lifecycle='retired' WHERE id=$1", [id.scope]); }, keep: newest("equipment_lifecycle_change", "disposal") }),
  kit("disposal", "principal", ({ id }) => ({ change: id.disposal, decision: "declined", reason: "Sell it instead" }), { also: ["admin"], others: ["admin"], keep: async ({ q, id }) => { await q("UPDATE campus_resource SET lifecycle='in_service' WHERE id=$1", [id.scope]); } }),
  { ...on("actions/department-labs.ts#departmentLabAction")("decide", "admin", ({ id }) => ({ allocation: id.allocation, decision: "declined", reason: "Exam that day" })) },
  desk("lab-place", "admin", ({ id }) => ({ lab: id.room, equipment: id.scope }), { keep: async ({ q, id }) => { [{ id: id.labThing }] = await q<{ id: string }>("SELECT equipment_id AS id FROM lab_equipment ORDER BY ctid DESC LIMIT 1"); } }),
  desk("lab-maintenance", "admin", ({ id }) => ({ equipment: id.labThing, kind: "fault", note: "Screen is dark", out_of_service: "on" }), { also: ["faculty", "hod"], keep: newest("lab_maintenance", "fault") }),
  desk("lab-close", "admin", ({ id }) => ({ record: id.fault, outcome: "New lamp" }), { also: ["faculty", "hod"] }),
  desk("import-stage", "admin", { source: "Old list", filename: "books.csv", text: "title,author,copies\nWaves,B. Writer,2\nCircuits,A. Writer,1\n" }, { makes: true, keep: newest("library_import", "books") }),
  desk("import-row", "admin", ({ id }) => ({ import: id.books, line: "2", action: "skip" })),
  desk("import-discard", "admin", ({ id }) => ({ import: id.books })),
  desk("import-apply", "admin", ({ id }) => ({ import: id.books })),
  // Buying
  buy("withdraw", "faculty", ({ id }) => ({ request: id.buyA }), { others: ["faculty2"], first: purchase("buyA", 1) }),
  buy("submit", "admin", ({ id }) => ({ request: id.buyA, recommendation: "Go" })),
  buy("decide", "principal", ({ id }) => ({ request: id.buyB, choice: id.buyBOffer, reason: "Fair price" }), { first: purchase("buyB", 2) }),
  buy("decline", "principal", ({ id }) => ({ request: id.buyB, reason: "Next year" })),
  buy("authorize", "principal", ({ id }) => ({ request: id.buyB, choice: id.buyBOffer, reason: "Fair price" })),
  buy("order", "admin", ({ id }) => ({ request: id.buyC, reference: "PO-9", ordered_on: day(0) }), { first: purchase("buyC", 3) }),
  buy("receive", "admin", ({ id }) => ({ request: id.buyD, received_on: day(0), note: "All ten" }), { also: ["faculty"], others: ["faculty2"], first: purchase("buyD", 4) }),
  // Invoices and fees
  money("invoice-return", "principal", billForm("billa", { note: "Wrong amount, check" }), { first: bill("billa") }),
  money("invoice-cancel", "admin", billForm("billa", { note: "Sent twice by them" })),
  money("invoice-resend", "admin", billForm("billb", { description: "Kits", amount: "8000", due: day(20), note: "Amount corrected" }), { first: bill("billb", "return") }),
  money("invoice-pay", "admin", billForm("billc", { payment: "PAY-7", paidOn: day(0) }), { first: bill("billc", "approve") }),
  money("invoice-reconcile", "admin2", billForm("billd", { payment: "PAY-BILLD", statement: "ST-1", amount: "9000" }), { first: bill("billd", "approve", "pay") }),
  money("fee-record", "admin", { usn: "4XX26EC001", code: "TUITION-1", label: "Tuition", amount: "5000", due: day(30) }, { first: async ({ q, who }) => {
    await q("INSERT INTO person_detail (institution_id,account_id,usn) VALUES ($1,$2,'4XX26EC001') ON CONFLICT (institution_id,account_id) DO UPDATE SET usn='4XX26EC001'", [f.institution, who.student.id]);
  }, keep: newest("fee_record", "fee") }),
  money("fee-decide", "principal", ({ id }) => ({ record: id.fee, decision: "approve", reason: "Matches the register" }), { keep: stay }),
  money("fee-import", "admin", { contents: `transaction_ref,usn,fee_code,amount_rupees,paid_on\nTX-1,4XX26EC001,TUITION-9,5000,${day(-1)}\n` }, { makes: true, keep: newest("fee_import", "feeImport") }),
  money("fee-resolve", "admin", ({ id }) => ({ import: id.feeImport, line: "2", resolution: "exclude", record: "", reason: "Not a fee of ours" })),
  { ...on("fees/review-actions.ts#feeReviewAction")("approve", "hod", async ({ q, id }) => { const [r] = await q<{ id: string; digest: string }>("SELECT id,evidence_sha256 AS digest FROM fee_review_rehearsal ORDER BY ctid DESC LIMIT 1"); id.sample = r.id; return { review: r.id, digest: r.digest }; }), others: ["hod2"], first: async world => {
    process.env.NEXUS_FEES_PREVIEW = "true";
    await act(world, "fees/review-actions.ts#feeReviewAction", "admin", "admin", { operation: "submit" });
  } },
  award("route", "admin", ({ id }) => ({ application: id.application2, note: "Eligible" }), { first: async world => {
    await world.q("DELETE FROM scholarship_application WHERE student_id=$1", [world.who.student.id]);
    await act(world, "actions/scholarships.ts#scholarshipAction", "student", "student", { operation: "apply", scheme: world.id.scheme, statement: "Please consider me." });
    await newest("scholarship_application", "application2")(world);
  }, keep: stay }),
  award("decide", "principal", ({ id }) => ({ application: id.application2, decision: "awarded", reason: "Strong marks" })),
  // Plans, evidence and agreements
  lead("milestone-add", "faculty", ({ id }) => ({ action: id.action, title: "Order parts", due: day(20) }), { also: ["hod"], others: ["faculty2", "hod2"], keep: newest("improvement_milestone", "step") }),
  lead("milestone-done", "faculty", ({ id }) => ({ milestone: id.step }), { others: ["faculty2"] }),
  lead("maintenance-schedule", "admin", ({ id }) => ({ item: id.scope, task: "Calibrate", due: day(9) }), { keep: newest("equipment_maintenance", "service2") }),
  lead("maintenance-complete", "admin", ({ id }) => ({ service: id.service2, outcome: "serviced", note: "Fine" })),
  lead("responsibility-assign", "admin", ({ id, who }) => ({ agreement: id.agreement, task: "Send interns", owner: who.faculty.id, due: day(60) }), { first: async ({ q, id, who }) => {
    await q("UPDATE partnership_agreement SET state='approved',decided_by=$2,decided_at=now(),decision_reason='Good' WHERE id=$1", [id.agreement, who.principal.id]);
  }, keep: newest("partnership_responsibility", "duty") }),
  lead("responsibility-done", "faculty", ({ id }) => ({ responsibility: id.duty }), { others: ["faculty2"] }),
  watch("agreement-reminder", "admin", ({ id }) => ({ agreement: id.agreement, days: "45" })),
  watch("agreement-document", "admin", ({ id }) => ({ agreement: id.agreement, note: "", file: new File([Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")], "agreement.pdf", { type: "application/pdf" }) })),
  watch("plan-revise", "admin", async world => ({ plan: world.id.plan2, revision: await column(world, "improvement_plan", "plan2"), title: "Better labs", purpose: "More kits", starts: day(1), ends: day(90), goal1: "Buy kits", target1: "25 kits" }), { first: async world => {
    await act(world, "actions/oversight.ts#oversightAction", "admin", "admin", { operation: "plan-draft", title: "Better labs two", purpose: "More kits", starts: day(1), ends: day(90), goal1: "Buy kits", target1: "20 kits" });
    await newest("improvement_plan", "plan2")(world);
    await act(world, "actions/oversight.ts#oversightAction", "principal", "principal", { operation: "plan-decide", plan: world.id.plan2, revision: "1", decision: "return", reason: "More kits" });
  }, keep: async world => {
    await act(world, "actions/oversight.ts#oversightAction", "principal", "principal", { operation: "plan-decide", plan: world.id.plan2, revision: await column(world, "improvement_plan", "plan2"), decision: "approve", reason: "Yes" });
    await newest("improvement_plan_goal", "planGoal")(world);
  } }),
  watch("plan-link", "hod", ({ id }) => ({ action: id.action, goal: `${id.plan2}|${id.planGoal}` }), { others: ["hod2"] }),
  watch("criterion-propose", "admin", { framework: "Fictional framework", code: "C1", title: "Teaching", description: "Good classes", applicability: "institution" }, { makes: true, keep: newest("accreditation_criterion", "criterion") }),
  watch("criterion-decide", "principal", ({ id }) => ({ criterion: id.criterion, decision: "approve", reason: "" }), { keep: stay }),
  lead("evidence-submit", "admin", ({ id }) => ({ criterion: id.criterion, claim: "We plan well", source: `research_project:${id.project}` }), { keep: newest("accreditation_evidence", "proof") }),
  watch("evidence-file", "admin", ({ id }) => ({ evidence: id.proof, criterion: id.criterion2 }), { first: async world => {
    await act(world, "actions/oversight.ts#oversightAction", "admin", "admin", { operation: "criterion-propose", framework: "Fictional framework", code: "C2", title: "Labs", description: "Good labs", applicability: "institution" });
    await newest("accreditation_criterion", "criterion2")(world);
    await act(world, "actions/oversight.ts#oversightAction", "principal", "principal", { operation: "criterion-decide", criterion: world.id.criterion2, decision: "approve" });
    await world.q("UPDATE accreditation_evidence SET criterion_id=NULL WHERE id=$1", [world.id.proof]);
  }, keep: stay }),
  lead("evidence-decide", "principal", ({ id }) => ({ evidence: id.proof, decision: "approve", reason: "Seen" })),
  watch("budget-draft", "admin", { financial_year: year(), title: "Labs", head1: "Kits", amount1: "50000" }, { makes: true, keep: newest("budget", "budget") }),
  watch("budget-revise", "admin", async world => ({ budget: world.id.budget, revision: await column(world, "budget", "budget"), title: "Labs", head1: "Kits", amount1: "60000" }), { first: async world => {
    await act(world, "actions/oversight.ts#oversightAction", "principal", "principal", { operation: "budget-decide", budget: world.id.budget, revision: "1", decision: "return", reason: "Add kits" });
  }, keep: stay }),
  watch("budget-decide", "principal", async world => ({ budget: world.id.budget, revision: await column(world, "budget", "budget"), decision: "approve", reason: "" }), { keep: newest("budget_head", "head") }),
  watch("budget-charge", "admin", ({ id }) => ({ request: id.buyC, head: id.head })),
  watch("budget-spend", "admin", ({ id }) => ({ head: id.head, amount: "1000", spent_on: day(0), reference: "B-7", description: "Wires", request: "" }), { keep: newest("budget_expenditure", "spent") }),
  watch("budget-void", "admin", ({ id }) => ({ entry: id.spent, reason: "Typed twice" })),
  { ...on("actions/resource-use.ts#resourceUseAction")("resource-correct", "admin", ({ id }) => ({ entry: id.reading, version: "1", reason: "Misread", quantity: "1250", source_kind: "bill", source_ref: "B-1", read_on: day(-5) })) },
  // Productions and mentors
  stage("rehearsal", "student", ({ id }) => ({ production: id.play, starts: at(6), ends: at(6, "12:00"), location: "Hall" }), { others: ["student2", "student3"], first: async ({ q, id, who }) => {
    id.play = randomUUID();
    await q("UPDATE club_proposal SET category_id='creative' WHERE id=$1", [id.club]);
    await q("INSERT INTO cultural_production (institution_id,id,club_id,title,summary,venue,performs_at,recorded_by) VALUES ($1,$2,$3,'Play','Short','Hall',now()+interval '30 days',$4)", [f.institution, id.play, id.club, who.student.id]);
  } }),
  stage("part", "student", ({ id }) => ({ production: id.play, kind: "cast", name: "King", places: "1" }), { others: ["student2", "student3"], keep: newest("cultural_role", "part") }),
  stage("request", "student2", ({ id }) => ({ part: id.part, note: "I can act" }), { redirects: true, keep: stay }),
  stage("decide", "student", ({ id, who }) => ({ request: `${id.part}|${who.student2.id}`, decision: "accepted", reason: "" }), { others: ["student2", "student3"], redirects: true }),
  mentor("approve", "admin", async ({ q, who }) => ({ faculty: who.faculty.id, revision: String((await q<{ revision: number }>("SELECT revision FROM mentor_listing WHERE faculty_id=$1", [who.faculty.id]))[0].revision) }), { first: async world => { await act(world, "actions/mentor-discovery.ts#mentorDiscoveryAction", "faculty", "faculty", { operation: "offer", expertise: "Sensors" }); }, keep: stay }),
  mentor("request", "student", ({ who }) => ({ faculty: who.faculty.id, message: "May I ask about sensors?" }), { keep: newest("mentor_contact_request", "ask") }),
  mentor("decide", "faculty", ({ id }) => ({ request: id.ask, decision: "accepted" }), { others: ["faculty2"] }),
  mentor("withdraw", "faculty", {}, { others: ["faculty2"], makes: true }),
  // The college's own set-up
  college("department", "admin", { name: "Refusal Mechanics" }, { makes: true }),
  college("scheme", "admin", { name: "Refusal 2030" }, { makes: true }),
  college("term", "admin", { name: "Refusal term", scheme: f.scheme }, { makes: true }),
  college("add-staff", "admin", { name: "Dev Driver", email: "dev.refusals@nexus.example.invalid", phone: "", "grant-role": "driver" }, { makes: true }),
  college("end", "admin", ({ id }) => ({ membership: id.post }), { first: async ({ q, id, who }) => { [{ id: id.post }] = await q<{ id: string }>("SELECT id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'", [f.institution, who.driver.id]); } }),
  { ...on("actions/search.ts#searchAction")("related-remove", "admin", ({ id }) => ({ id: id.words })), first: async world => {
    await act(world, "actions/search.ts#searchAction", "admin", "admin", { operation: "related-add", words: "marks, grades" });
    await newest("search_synonym", "words")(world);
  } },
  { ...on("actions/student-admission.ts#studentAdmission")("revoke", "admin", ({ id }) => ({ admission: id.admission })), first: async world => {
    await act(world, "actions/student-admission.ts#studentAdmission", "admin", "admin", { operation: "approve", email: "admit2@nexus.example.invalid", section: f.section, term: f.term });
    await newest("student_admission", "admission")(world);
  } },
  { ...on("actions/faculty-collaboration.ts#collaborationAction")("decide", "hod", ({ id }) => ({ share: id.share, decision: "approve", reason: "Fine" })), others: ["hod2"] },
  { ...on("actions/faculty-collaboration.ts#collaborationAction")("revoke", "faculty", ({ id }) => ({ share: id.share })), others: ["hod2"] },
];
