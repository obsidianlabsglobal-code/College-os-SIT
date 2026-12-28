// Refusal cases for parents, student care, talk, teachers' groups, the timetable, exam seating, semesters and AURA.
import { randomUUID } from "node:crypto";
import { fixtures as f } from "../../../scripts/fixtures";
import { at, day, newest, on, type Case, type World } from "../action-cases";

const parents = on("actions/guardian.ts#guardianWorkspace"), parent = on("actions/guardian.ts#guardianSelf"), care = on("actions/student-care.ts#studentCareAction"), life = on("actions/student-life.ts#studentLifeAction"),
  group = on("actions/faculty-communities.ts#facultyGroupAction"), table = on("timetable/actions.ts#timetableAction"), grid = on("timetable/grid/actions.ts#timetableGridAction"), upload = on("timetable/upload/actions.ts#timetableUploadAction"),
  seat = on("actions/exam-seating.ts#seatingAction"), semester = on("actions/semester.ts#semesterRecordAction"), exam = on("actions/see-eligibility.ts#eligibilityAction"), aura = on("actions/aura.ts#auraAction"),
  spend = on("actions/aura-platform.ts#spendAction"), pilot = on("actions/innovation.ts#innovationAction");
const stay = async () => undefined;
type Role = "student" | "faculty" | "hod" | "admin" | "principal";
const act = (world: World, file: string, who: string, role: Role, fields: Record<string, string | string[]>) => world.send(file, who, role, fields);
/** A form of the linked parent: they have no role here, so only the person counts. */
const own = (operation: string, form: Case["form"], more: Partial<Case> = {}): Case => ({ ...parent(operation, "nobody", form, { personal: true, others: ["rival", "student2"], ...more }), role: "student" });
const revision = async ({ q, id }: World, tableName: string, key: string) => String((await q<{ revision: number }>(`SELECT revision FROM ${tableName} WHERE id=$1`, [id[key]]))[0]?.revision);
const plan = async (world: World, key = "seating") => ({ plan: world.id[key], revision: await revision(world, "exam_seating_plan", key) });
const meetingOf = (key: string, when: string) => async ({ q, id, who }: World) => {
  id[key] = randomUUID();
  await q("INSERT INTO guardian_meeting (institution_id,id,link_id,faculty_id,requested_by,topic,starts_at) VALUES ($1,$2,$3,$4,$5,'Progress',now()+$6::interval)", [f.institution, id[key], id.link, who.faculty.id, who.nobody.id, when]);
};
const classOn = (key: string, offset: number, hour: string, state = "published") => async ({ q, id, who }: World) => {
  id[key] = randomUUID();
  await q("INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,room_id,faculty_id,slot,state,created_by,published_at) VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange($7::timestamptz,$7::timestamptz+interval '1 hour'),$8,$9,CASE WHEN $8<>'draft' THEN now() END)",
    [f.institution, id[key], f.offering, f.section, id.room, who.faculty.id, `${at(offset, hour)}+05:30`, state, who.admin.id]);
};

export const peopleCases: Case[] = [
  // Parents
  own("message", ({ id, who }) => ({ link: id.link, faculty: who.faculty.id, body: "How is the term going?" }), { first: async world => {
    await act(world, "actions/guardian.ts#guardianWorkspace", "student", "student", { operation: "grant", link: world.id.link, types: ["attendance", "messages", "service_requests", "meetings"], categories: ["enrollment_letter"], purpose: "Follow my progress", days: "90" });
  }, keep: stay }),
  own("raise-request", ({ id }) => ({ link: id.link, category: "enrollment_letter", description: "A letter for the bank" })),
  own("request-meeting", ({ id, who }) => ({ link: id.link, faculty: who.faculty.id, topic: "Progress", at: at(6, "16:00") }), { keep: newest("guardian_meeting", "parentMeeting") }),
  own("cancel-meeting", ({ id }) => ({ link: id.link, meeting: id.parentMeeting })),
  parents("reply", "faculty", ({ id }) => ({ link: id.link, body: "Very well" }), { others: ["faculty2"] }),
  parents("decide-meeting", "faculty", ({ id }) => ({ meeting: id.parentMeeting, decision: "accept", place: "Room 2", note: "" }), { others: ["faculty2"] }),
  parents("record-meeting", "faculty", ({ id }) => ({ meeting: id.pastMeeting, held: "yes" }), { others: ["faculty2"], first: async world => { await meetingOf("pastMeeting", "-2 hours")(world); await world.q("UPDATE guardian_meeting SET state='accepted',place='Room 2',decided_at=now()-interval '3 hours' WHERE id=$1", [world.id.pastMeeting]); } }),
  parents("revoke", "student", ({ id }) => ({ grant: id.parentGrant }), { others: ["student2"], first: async ({ q, id }) => { [{ id: id.parentGrant }] = await q<{ id: string }>("SELECT id FROM guardian_grant WHERE link_id=$1 AND revoked_at IS NULL ORDER BY ctid DESC LIMIT 1", [id.link]); } }),
  parents("record-relationship", "admin", ({ who }) => ({ student: who.student3.id, email: "aunt.refusals@nexus.example.invalid", relationship: "other_family" }), { keep: async world => {
    await newest("guardian_link", "link3")(world);
    await world.q("UPDATE guardian_link SET student_confirmed_at=now(),guardian_id=$2,guardian_name='Aunt Fictional',guardian_accepted_at=now() WHERE id=$1", [world.id.link3, world.who.nobody.id]);
  } }),
  parents("check-identity", "admin", ({ id }) => ({ link: id.link3, evidence: "government_photo_id", outcome: "verified" })),
  parents("confirm", "student", ({ id }) => ({ link: id.link4 }), { others: ["student2"], first: async ({ q, id, who }) => {
    id.link4 = randomUUID();
    await q("INSERT INTO guardian_link (institution_id,id,student_id,guardian_email,relationship,initiated_by,created_by) VALUES ($1,$2,$3,'uncle.refusals@nexus.example.invalid','other_family','office',$4)", [f.institution, id.link4, who.student.id, who.admin.id]);
  } }),
  own("leave", ({ id }) => ({ link: id.link })),
  parents("end-link", "student", ({ id }) => ({ link: id.link }), { also: ["admin"], others: ["student2"] }),
  parents("withdraw-policy", "admin", { reason: "Under review" }, { makes: true }),
  // Student care
  care("diary-summary", "faculty", ({ id }) => ({ assignment: id.pair, semester: "3", summary: "Steady work" }), { others: ["faculty2"] }),
  care("ptm-schedule", "hod", { section: f.section, date: day(12), time: "10:00", place: "Hall", agenda: "Results" }, { also: ["faculty"], makes: true, keep: newest("parent_teacher_meeting", "ptm") }),
  care("ptm-edit", "hod", ({ id }) => ({ meeting: id.ptm, date: day(13), time: "11:00", place: "Hall", agenda: "Results" }), { also: ["faculty"] }),
  care("ptm-cancel", "hod", ({ id }) => ({ meeting: id.ptm, reason: "Hall is busy" }), { also: ["faculty"], redirects: true }),
  care("ptm-outcome", "hod", ({ id, who }) => ({ meeting: id.ptm, student: who.student.id, status: "rescheduled", note: "Next week" }), { also: ["faculty"] }),
  care("committee-add", "principal", ({ who }) => ({ account: who.faculty.id }), { also: ["admin"], keep: newest("ragging_committee_member", "seatOnCommittee") }),
  care("ragging-note", "faculty", ({ id }) => ({ report: id.ragging, body: "Spoke to the canteen" }), { others: ["faculty2"], also: ["principal"], redirects: true }),
  care("ragging-close", "faculty", ({ id }) => ({ report: id.ragging, outcome: "Warned both" }), { others: ["faculty2"], also: ["principal"], redirects: true }),
  care("committee-remove", "principal", ({ id }) => ({ member: id.seatOnCommittee }), { also: ["admin"] }),
  care("undertaking", "admin", ({ who }) => ({ student: who.student.id, submitted: "yes", submitted_on: day(-2) })),
  // Talk, mentoring and offices
  life("discussion-start", "student", { title: "Lost notes", body: "Has anyone seen my notes?" }, { also: ["faculty", "admin"], makes: true, keep: newest("community_discussion", "talk1") }),
  life("discussion-reply", "student2", ({ id }) => ({ thread: id.talk1, body: "Ask the desk" }), { also: ["faculty", "admin"], keep: newest("community_discussion", "talk2", "thread_id IS NOT NULL") }),
  life("discussion-report", "student", ({ id }) => ({ kind: "community", post: id.talk2, reason: "Rude" }), { others: [], keep: newest("discussion_report", "talkReport") }),
  life("discussion-resolve", "admin", ({ id }) => ({ report: id.talkReport, outcome: "kept", note: "Fine" }), { also: ["principal"] }),
  life("discussion-hide", "admin", ({ id }) => ({ post: id.talk2, reason: "Off topic" }), { also: ["principal"] }),
  life("mentorship-request", "student2", { mentor: "", reason: "I would like advice" }, { makes: true, keep: newest("mentorship_request", "mentorAsk") }),
  life("mentorship-decide", "admin", ({ id, who }) => ({ request: id.mentorAsk, decision: "approve", note: "Good match", mentor: who.faculty.id }), { also: ["hod", "principal"] }),
  life("mentorship-withdraw", "student2", ({ id }) => ({ request: id.mentorAsk }), { others: ["student"] }),
  life("office-withdraw", "admin", ({ id }) => ({ entry: id.officeEntry }), { first: async world => {
    await act(world, "actions/student-life.ts#studentLifeAction", "admin", "admin", { operation: "office-publish", name: "Exam office", location: "Room 1", hours: "9 to 4", requirements: "Bring your ID", channel: "counter", contact: "Window 2" });
    await newest("office_directory_entry", "officeEntry")(world);
  } }),
  life("representative-end", "admin", ({ id }) => ({ representative: id.rep, reason: "Term over" }), { first: async world => {
    await act(world, "actions/student-life.ts#studentLifeAction", "admin", "admin", { operation: "representative-record", student: world.who.student.id, position: "Class representative", basis: "elected", reason: "Vote" });
    await newest("student_representative", "rep")(world);
  } }),
  life("society-join", "student3", ({ id }) => ({ club: id.club }), { also: ["faculty"] }),
  // Teachers' groups
  group("respond", "faculty2", ({ id }) => ({ group: id.group, decision: "accept" }), { redirects: true, others: ["faculty"], first: async world => { await act(world, "actions/faculty-communities.ts#facultyGroupAction", "faculty", "faculty", { operation: "invite", group: world.id.group, invitee: world.who.faculty2.id }); }, keep: stay }),
  group("post", "faculty", ({ id }) => ({ group: id.group, body: "New kits came" }), { redirects: true }),
  group("submit", "faculty", ({ id }) => ({ group: id.group, title: "Lab guide", body: "Step one" }), { redirects: true, keep: newest("faculty_group_draft", "guide") }),
  group("revise", "faculty", ({ id }) => ({ draft: id.guide, body: "Step one and two" }), { redirects: true, others: ["faculty2"] }),
  group("review", "faculty2", ({ id }) => ({ draft: id.guide, revision: "1", decision: "approve", comment: "" }), { redirects: true, others: ["faculty"], keep: stay }),
  group("release", "faculty", ({ id }) => ({ draft: id.guide, revision: "1", kind: "full", abstract: "" }), { redirects: true }),
  group("remove", "faculty", ({ id, who }) => ({ group: id.group, member: who.faculty2.id }), { redirects: true, others: ["faculty2"] }),
  group("leave", "faculty2", ({ id }) => ({ group: id.group }), { redirects: true }),
  // The timetable
  table("batch-create", "admin", { section: f.section, number: "7", name: "Batch seven" }, { makes: true, keep: newest("lab_batch", "batch") }),
  table("batch-place", "admin", ({ id, who }) => ({ section: f.section, batch: id.batch, student: who.student.id }), { also: ["faculty"], others: ["faculty2"] }),
  table("move", "admin", async world => ({ session: world.id.lesson, revision: await revision(world, "class_session", "lesson"), room: world.id.room, start: at(16, "15:00"), end: at(16, "16:00"), reason: "Seminar" }), { first: classOn("lesson", 16, "09:00") }),
  table("move-room", "admin", async world => ({ session: world.id.lesson, revision: await revision(world, "class_session", "lesson"), room: world.id.hallC, reason: "Bigger room" }), { first: async ({ q, id }) => {
    id.hallC = randomUUID();
    await q("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,'Refusal hall C','room','Block C',60)", [f.institution, id.hallC]);
    await q("INSERT INTO teaching_room_alternative (institution_id,source_room_id,replacement_room_id) VALUES ($1,$2,$3)", [f.institution, id.room, id.hallC]);
  } }),
  table("cancel", "admin", async world => ({ session: world.id.lesson, revision: await revision(world, "class_session", "lesson"), reason: "Holiday" })),
  table("attendance", "faculty", async world => ({ session: world.id.lessonDone, revision: await revision(world, "class_session", "lessonDone"), reason: "", [`mark:${world.who.student.id}`]: "absent", [`mark:${world.who.student3.id}`]: "present" }), { others: ["faculty2"], first: classOn("lessonDone", -3, "09:00"), keep: stay }),
  table("correction-request", "student", ({ id }) => ({ session: id.lessonDone, reason: "I was there" }), { others: ["student2"], keep: newest("attendance_correction", "correction2") }),
  table("correction-decide", "faculty", ({ id }) => ({ correction: id.correction2, decision: "decline", reason: "Not on the sheet" }), { others: ["faculty2"] }),
  // The number of the target that is there now: another test may have left one for this class.
  table("target", "admin", async ({ q }) => ({ offering: f.offering, revision: String((await q<{ n: number }>("SELECT coalesce(max(revision),0)::int AS n FROM attendance_planning_target WHERE institution_id=$1 AND offering_id=$2", [f.institution, f.offering]))[0].n), percent: "85", source: "Course plan" }), { makes: true }),
  grid("slot", "admin", ({ who }) => ({ section: f.section, day: "6", period: "0", span: "1", offering: f.offering, faculty: who.faculty.id, room: "", batch: "", series: "", reason: "", also: [] }), { also: ["hod", "principal"], first: async world => {
    await act(world, "timetable/grid/actions.ts#timetableGridAction", "admin", "admin", { operation: "periods", revision: "0", label: ["1", "2"], start: ["07:00", "08:00"], end: ["08:00", "09:00"], kind: ["class", "class"] });
  }, keep: async world => { [{ series_id: world.id.series }] = await world.q<{ series_id: string }>("SELECT series_id FROM class_session WHERE section_id=$1 AND state='draft' ORDER BY ctid DESC LIMIT 1", [f.section]); } }),
  grid("clear", "admin", ({ id }) => ({ section: f.section, series: id.series, reason: "" }), { also: ["hod", "principal"] }),
  grid("publish", "admin", { section: f.section }, { also: ["hod", "principal"] }),
  grid("term-end", "admin", { term: f.term, ends: day(90) }, { also: ["hod", "principal"], makes: true }),
  upload("dismiss", "admin", ({ id }) => ({ upload: id.sheet }), { also: ["hod", "principal"], first: async ({ q, id, who }) => {
    id.sheet = randomUUID();
    await q("INSERT INTO timetable_upload (institution_id,id,section_id,file_name,draft,state,uploaded_by,uploaded_role) VALUES ($1,$2,$3,'week.csv','{}','waiting',$4,'faculty')", [f.institution, id.sheet, f.section, who.faculty.id]);
  } }),
  // Exam seating
  seat("draft", "admin", ({ id }) => ({ sittings: [id.paper] }), { redirects: true, first: async ({ q, id, who }) => {
    for (const [key, hall, hours] of [["paper", "hallA", "10:00"], ["paper2", "hallB", "10:00"]]) {
      id[key] = randomUUID(); id[hall] = randomUUID();
      await q("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Block C',60)", [f.institution, id[hall], `Refusal ${hall}`]);
      await q("INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at) VALUES ($1,$2,$3,$4,'internal',$5,tstzrange($6::timestamptz,$6::timestamptz+interval '1 hour'),$7,$8,'published',$9,now())",
        [f.institution, id[key], f.offering, f.section, `Refusal ${key}`, `${at(key === "paper" ? 24 : 26, hours)}+05:30`, id[hall], who.faculty2.id, who.admin.id]);
    }
  }, keep: newest("exam_seating_plan", "seating") }),
  seat("add-exams", "admin", async world => ({ ...await plan(world), sittings: [world.id.paper3] }), { first: async ({ q, id, who }) => {
    // Another class writes at the same time.
    id.paper3 = randomUUID();
    await q("INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at) SELECT institution_id,$2,$3,$4,'internal','Refusal paper3',slot,$5,$6,'published',$7,now() FROM exam_sitting WHERE id=$1",
      [id.paper, id.paper3, id.offering2, id.section2, id.hallB, who.hod2.id, who.admin.id]);
  } }),
  seat("room", "admin", async world => ({ ...await plan(world), room: world.id.hallA, rows: "5", perRow: "4", unusable: "" }), { keep: stay }),
  seat("invigilators", "admin", async world => ({ ...await plan(world), room: world.id.hallA, people: [world.who.faculty2.id] }), { keep: stay }),
  seat("make", "admin", plan, { keep: stay }),
  seat("place", "admin", async world => ({ ...await plan(world), student: world.who.student.id, room: world.id.hallA, row: "3", seat: "2" }), { keep: stay }),
  seat("release", "admin", async world => ({ ...await plan(world), student: world.who.student.id })),
  seat("remove-room", "admin", async world => ({ ...await plan(world), room: world.id.hallA })),
  seat("publish", "admin2", async world => ({ ...await plan(world), note: "Bring your ID" }), { keep: stay }),
  seat("update", "admin", plan, { reads: true }),
  seat("change-invigilators", "admin", async world => ({ ...await plan(world), room: world.id.hallA, people: [world.who.faculty.id] })),
  seat("copy", "admin", plan, { redirects: true }),
  seat("withdraw", "admin", async world => ({ ...await plan(world), reason: "Hall is flooded" }), { redirects: true }),
  seat("absent", "faculty2", ({ id, who }) => ({ plan: id.seating, room: id.hallA, student: who.student.id }), { also: ["admin"], others: ["faculty"], first: async ({ q, id }) => { for (const [name, key] of [["exam_sitting", "paper"], ["exam_seating_plan", "seating"]]) await q(`UPDATE ${name} SET slot=tstzrange(clock_timestamp()-interval '10 minutes',clock_timestamp()+interval '50 minutes') WHERE id=$1`, [id[key]]); }, keep: stay }),
  seat("present", "faculty2", ({ id, who }) => ({ plan: id.seating, room: id.hallA, student: who.student.id }), { also: ["admin"], others: ["faculty"] }),
  seat("incident", "faculty2", ({ id }) => ({ plan: id.seating, room: id.hallA, note: "Lights went out" }), { also: ["admin"], others: ["faculty"] }),
  // Eligibility and a new semester
  exam("condonation-decide", "principal", ({ id }) => ({ condonation: id.condonation, decision: "approve", reason: "Papers seen" }), { first: async world => {
    await act(world, "actions/see-eligibility.ts#eligibilityAction", "hod", "hod", { operation: "condonation-review", condonation: world.id.condonation, decision: "recommend", reason: "Papers seen" });
  } }),
  exam("condonation-request", "student", { offering: f.offering, student: "", reason: "I was in hospital" }, { also: ["faculty"], others: ["student2"], makes: true, first: async ({ q, id, who, send }) => {
    // Marks the student has, a band so wide that one missed class is inside it, and no request open.
    const test = randomUUID();
    await q("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by) VALUES ($1,$2,$3,'Second test',20,$4)", [f.institution, test, f.offering, who.faculty.id]);
    await send("actions/internal-marks.ts#internalMarksAction", "faculty", "faculty", { operation: "marks-save", assessment: test, [`m:${who.student.id}`]: "15" });
    await q("UPDATE internal_assessment SET published_at=now(),published_by=$2 WHERE id=$1", [test, who.faculty.id]);
    await q("DELETE FROM attendance_condonation WHERE id=$1", [id.condonation]);
    await send("actions/see-eligibility.ts#eligibilityAction", "admin", "admin", { operation: "rule-save", scheme: f.scheme, revision: String((await q<{ n: number }>("SELECT coalesce(max(revision),0)::int AS n FROM see_eligibility_rule WHERE scheme_id=$1", [f.scheme]))[0].n), cie_max_marks: "50", cie_min_percent: "0", attendance_min_percent: "100", condonation_floor_percent: "0" });
  } }),
  exam("freeze", "hod", { offering: f.offering, confirm: "yes" }, { others: ["hod2"], also: ["admin"], makes: true }),
  semester("take-out", "admin", ({ id, who }) => ({ move: id.move, student: who.student.id, reason: "detained", note: "" }), { also: ["hod"], others: ["hod2"], keep: stay }),
  semester("bring", "admin", ({ id, who }) => ({ move: id.move, student: who.student.id }), { also: ["hod"], others: ["hod2"] }),
  // AURA: previews that wait for the person's own yes, and what the office may spend. No provider is asked.
  aura("preview", "student", ({ id }) => ({ club: id.club, title: "Robot day two", location: "Hall", requirements: "None", audience: "eligible", starts: at(20), ends: at(20, "12:00"), capacity: "20" }), { others: ["student2"], keep: newest("aura_task", "auraPlan") }),
  aura("confirm", "student", ({ id }) => ({ id: id.auraPlan }), { others: ["student2"] }),
  aura("cancel", "student", ({ id }) => ({ id: id.auraPlan }), { others: ["student2"] }),
  aura("retry", "student", ({ id }) => ({ id: id.auraPlan }), { others: ["student2"], first: async world => { await act(world, "actions/aura.ts#auraAction", "student", "student", { operation: "cancel", id: world.id.auraPlan }); } }),
  spend("remove-cap", "admin", { feature: "all", period: "day" }, { makes: true, first: async world => { await act(world, "actions/aura-platform.ts#spendAction", "admin", "admin", { operation: "set-cap", feature: "all", period: "day", usd: "1" }); } }),
  spend("import-statement", "admin", { reference: "Bill 4", provider: "anthropic", from: day(-30), to: day(-1), csv: `request_id,date,model,input_tokens,output_tokens,amount_usd\nreq-1,${day(-3)},claude,10,10,0.10\n` }, { makes: true, keep: newest("aura_provider_statement", "statement") }),
  spend("review", "admin", ({ id }) => ({ statement: id.statement, sequence: "1", note: "Seen" })),
  pilot("measure", "hod", { experiment: "learning-recovery", offering: "", threshold: "60" }, { also: ["faculty", "admin", "principal"], makes: true, redirects: true, keep: newest("innovation_measurement", "measured") }),
  pilot("decide", "principal", ({ id }) => ({ experiment: "learning-recovery", measurement: id.measured, decision: "revise", reason: "Too few people" }), { also: ["hod", "admin"], redirects: true }),
  pilot("withdraw", "student", { experiment: "outcome-graph" }, { makes: true, first: async world => { await act(world, "actions/innovation.ts#innovationAction", "student", "student", { operation: "join", experiment: "outcome-graph" }); } }),
];
