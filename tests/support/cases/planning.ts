// Refusal cases for the college's planning page: exams, plans, teaching, students' groups, meetings and the college's own settings.
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { fixtures as f } from "../../../scripts/fixtures";
import { at, day, newest, on, type Case, type World } from "../action-cases";

const plan = on("actions/planning.ts#planningAction");
const stay = async () => undefined;
const act = (world: World, who: string, role: "student" | "faculty" | "hod" | "admin" | "principal", fields: Record<string, string | string[]>) => world.send("actions/planning.ts#planningAction", who, role, fields);
/** A tiny real PNG. */
const png = () => {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (name: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(name), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body)); return Buffer.concat([size, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(64, 0); head.writeUInt32BE(64, 4); head[8] = 8; head[9] = 2;
  return new File([Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc(64 * (64 * 3 + 1)))), chunk("IEND", Buffer.alloc(0))])], "logo.png", { type: "image/png" });
};

export const planningCases: Case[] = [
  // Exams
  plan("exam-draft", "admin", ({ id, who }) => ({ offering: f.offering, kind: "external", title: "Refusal IA", start: at(21, "10:00"), end: at(21, "11:00"), room: id.room, invigilator: who.faculty2.id, source: "University timetable 4" }), { keep: newest("exam_sitting", "exam") }),
  plan("exam-publish", "admin", ({ id }) => ({ exam: id.exam, revision: "1" }), { keep: stay }),
  plan("exam-registration", "admin", ({ id, who }) => ({ exam: id.exam, students: [who.student.id], status: "registered", note: "" })),
  plan("exam-cancel", "admin", ({ id }) => ({ exam: id.exam, reason: "Moved" })),
  // Plans and teaching
  plan("action-create", "hod", ({ who }) => ({ title: "Fix the lab", measure: "All benches work", owner: `${who.faculty.id}|${f.department}`, due: day(40), goal: "" }), { others: ["hod2"], keep: newest("improvement_action", "action") }),
  plan("action-update", "faculty", ({ id }) => ({ action: id.action, progress: "40", note: "Half done" }), { others: ["faculty2"] }),
  plan("allocation-propose", "hod", ({ who }) => ({ offering: f.offering, faculty: who.faculty2.id, reason: "Fewer hours" }), { also: ["admin"], others: ["hod2"], keep: newest("allocation_proposal", "teachingPlan") }),
  plan("allocation-decide", "admin", ({ id }) => ({ proposal: id.teachingPlan, decision: "reject", reason: "Not this term" }), {}),
  plan("offboard", "admin", ({ who }) => ({ account: who.faculty2.id })),
  plan("dev-plan", "faculty", { department: f.department, title: "Lab safety", target: day(60), hours: "6" }, { also: ["hod"], makes: true, keep: newest("development_plan", "devPlan") }),
  plan("dev-plan-drop", "faculty", ({ id }) => ({ plan: id.devPlan }), { also: ["hod"], others: ["faculty2"] }),
  plan("dev-add", "faculty", { department: f.department, title: "Signals course", completed: day(-9), hours: "12", evidence: "Certificate 4", plan: "" }, { also: ["hod"], makes: true, keep: newest("development_record", "devRecord") }),
  plan("dev-decide", "hod", ({ id }) => ({ record: id.devRecord, decision: "verify", reason: "Seen" }), { others: ["hod2"] }),
  plan("research-propose", "faculty", { department: f.department, title: "Small sensors", summary: "Cheap and small" }, { also: ["hod"], makes: true, keep: newest("research_project", "smallProject", "title='Small sensors'") }),
  plan("research-decide", "hod", ({ id }) => ({ project: id.smallProject, decision: "approve", reason: "Useful", disclosure: "department" }), { others: ["hod2"], keep: stay }),
  plan("research-milestone", "faculty", ({ id }) => ({ project: id.smallProject, title: "First board", due: day(30) }), { others: ["faculty2"], keep: newest("research_milestone", "smallMilestone") }),
  plan("research-done", "faculty", ({ id }) => ({ milestone: id.smallMilestone, evidence: "Photo of the board" }), { others: ["faculty2"] }),
  // The class: teams, questions, study groups
  plan("team-create", "faculty", ({ who }) => ({ offering: f.offering, name: "Team one", students: [who.student.id] }), { others: ["faculty2"], keep: stay }),
  plan("milestone-add", "faculty", { offering: f.offering, title: "Report", due: at(12) }, { makes: true, others: ["faculty2"], keep: newest("team_milestone", "teamMilestone") }),
  plan("evidence-submit", "student", ({ id }) => ({ milestone: id.teamMilestone, body: "Our report" }), { others: ["student2"], keep: newest("milestone_evidence", "teamEvidence") }),
  plan("evidence-review", "faculty", ({ id }) => ({ evidence: id.teamEvidence, decision: "accepted", note: "Good" }), { others: ["faculty2"] }),
  plan("question-save", "faculty", { department: f.department, topic: "Loops", visibility: "private", prompt: "Write a loop", marks: "5", difficulty: "" }, { makes: true, keep: newest("bank_question", "bankQuestion", "topic='Loops'") }),
  plan("compose", "faculty", ({ id }) => ({ offering: f.offering, title: "From the bank", deadline: at(14), questions: [id.bankQuestion] }), { others: ["faculty2"], redirects: true }),
  plan("group-create", "student", { offering: f.offering, name: "Night readers", capacity: "5" }, { others: ["student2"], keep: newest("study_group", "studyGroup") }),
  plan("group-join", "student3", ({ id }) => ({ group: id.studyGroup }), { others: ["student2"], first: async ({ q, who }) => {
    await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student') ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL", [f.institution, f.offering, who.student3.id]);
  }, keep: stay }),
  plan("group-leave", "student3", ({ id }) => ({ group: id.studyGroup }), { others: ["student2"] }),
  // The catalogue and lent duties
  plan("rename", "admin", { target: `course|${f.course}`, name: "Programming one", reason: "New syllabus" }, { makes: true }),
  plan("catalog-hide", "admin", { offering: f.offering }, { makes: true, first: async world => { await act(world, "admin", "admin", { operation: "catalog-show", offering: f.offering }); } }),
  plan("catalog-show", "admin", { offering: f.offering }, { makes: true, first: async world => { await act(world, "admin", "admin", { operation: "catalog-hide", offering: f.offering }); } }),
  plan("delegation-grant", "admin", ({ who }) => ({ duty: "calendar", delegate: who.faculty.id, days: "20", reason: "Leave", lab: "" }), { keep: newest("delegation", "delegation") }),
  plan("delegation-revoke", "admin", ({ id }) => ({ delegation: id.delegation }), { keep: stay }),
  // Certificates
  plan("certificate-draft", "admin", ({ who }) => ({ student: who.student.id, kind: "bonafide" }), { keep: newest("certificate", "letter2", "state='draft'") }),
  plan("certificate-from-request", "admin", ({ id }) => ({ request: id.bonafideAsk }), { first: async ({ q, id, who }) => {
    id.bonafideAsk = randomUUID();
    await q("INSERT INTO service_request (institution_id,id,student_id,description,category) VALUES ($1,$2,$3,'A bonafide certificate please','enrollment_letter')", [f.institution, id.bonafideAsk, who.student2.id]);
  } }),
  plan("certificate-issue", "admin2", ({ id }) => ({ certificate: id.letter2 }), { keep: stay }),
  plan("certificate-revoke", "admin", ({ id }) => ({ certificate: id.letter2, reason: "Wrong year" })),
  // Meetings
  plan("meeting-schedule", "hod", ({ who }) => ({ title: "Timetable", start: at(4, "15:00"), agenda: "Rooms", participants: [who.faculty.id], length: "30" }), { also: ["faculty", "admin", "principal"], makes: true, keep: async world => { await newest("meeting", "meeting")(world); await world.q("UPDATE meeting SET starts_at=now()-interval '2 hours' WHERE id=$1", [world.id.meeting]); } }),
  plan("meeting-minutes", "hod", ({ id }) => ({ meeting: id.meeting, minutes: "Room 4 is free" }), { others: ["hod2", "faculty"], keep: stay }),
  plan("meeting-action", "hod", ({ id, who }) => ({ meeting: id.meeting, owner: who.faculty.id, title: "Send the list", due: day(6) }), { others: ["hod2", "faculty"], keep: newest("meeting_action", "meetingAction") }),
  plan("meeting-done", "faculty", ({ id }) => ({ action: id.meetingAction }), { others: ["faculty2"] }),
  // A person's own page
  plan("portfolio-remove", "student", ({ id }) => ({ source: "certificate", id: id.certificate }), { others: ["student2"], keep: stay }),
  plan("portfolio-add", "student", ({ id }) => ({ source: "certificate", id: id.certificate }), { others: ["student2"] }),
  plan("preferences-save", "student", { large_text: "on", discoverable: "on", locale: "en-IN" }, { makes: true, also: ["faculty", "hod", "admin", "principal", "transport", "driver"] }),
  plan("subscriptions-save", "student", { in_app: [], phone: [] }, { makes: true, also: ["faculty", "hod", "admin", "principal", "transport", "driver"] }),
  plan("interests-save", "student", { interests: "Sensors" }, { makes: true }),
  // The college
  plan("service-publish", "admin", { category: "health", name: "First aid room", description: "For cuts and fevers", contact: "Room 1", hours: "9 to 5" }, { makes: true, keep: newest("support_service", "service") }),
  plan("service-withdraw", "admin", ({ id }) => ({ id: id.service })),
  plan("access-schedule", "admin", ({ who }) => ({ account: who.faculty2.id, endsOn: day(30), reason: "Contract ends" }), { keep: stay }),
  plan("access-cancel", "admin", ({ who }) => ({ account: who.faculty2.id })),
  plan("reinstate", "admin", ({ who }) => ({ account: who.student2.id }), { redirects: true, first: async world => { await act(world, "admin", "admin", { operation: "suspend", account: world.who.student2.id, reason: "Test" }); }, keep: stay }),
  plan("channels-save", "admin", { staffEmail: "on" }, { makes: true }),
  plan("institution-profile", "admin", { shortName: "RC", academicYear: "2026-27" }, { makes: true }),
  plan("college-locale", "admin", { locale: "en-IN" }, { makes: true, first: async ({ q }) => { await q("UPDATE institution SET locale=NULL WHERE id=$1", [f.institution]).catch(() => undefined); } }),
  plan("college-logo", "admin", () => ({ logo: png() }), { makes: true, keep: stay }),
  plan("college-logo-remove", "admin", {}, { makes: true }),
  plan("campus-add", "admin", { name: "Refusal east campus", address: "Ring road" }, { makes: true, keep: newest("campus", "campus", "name='Refusal east campus'") }),
  plan("campus-retire", "admin", ({ id }) => ({ campus: id.campus })),
  plan("department-switch", "admin", { department: f.otherDepartment, active: "false", reason: "Closed" }, { makes: true }),
];
