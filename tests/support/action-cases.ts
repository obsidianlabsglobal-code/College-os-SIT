// The table behind tests/action-refusals.test.ts: for every server action that writes, one form the right person may send, who
// that is, and what else must be tried with it. Records the later cases need are made by the earlier ones, through the actions
// themselves where that is short, or as fictional rows by the database owner. Fictional data only.
import { randomUUID } from "node:crypto";
import { fixtures as f, demoEmail } from "../../scripts/fixtures";
import type { Role } from "../../lib/scope";
import type { Fields, Person } from "./act";

export type World = { q: <R = Record<string, unknown>>(text: string, values?: unknown[]) => Promise<R[]>; who: Record<string, Person>; id: Record<string, string>;
  /** The person sends a form to an action for real, for the steps before the case's own (a preview, for example). */
  send: (action: string, who: string, role: Role, fields: Fields) => Promise<Record<string, unknown>> };
type Run = (...args: unknown[]) => Promise<unknown>;
export type Case = {
  /** The file under app/ and the exported name. */
  action: string;
  name: string;
  /** The person whose form this is; every other role is tried and must be refused. */
  as: string;
  /** The workspace role it is sent in, when it is not the person's usual one. */
  role?: Role;
  form: Fields | ((world: World) => Fields | Promise<Fields>);
  /** Roles this action is also meant for, so they are not tried as strangers to it. */
  also?: Role[];
  /** People of a fitting role who still must be refused, because the record is someone else's. */
  others?: string[];
  /** The form names no record made here, so in another college it may make that college's own record, and must leave this one alone. */
  makes?: boolean;
  /** The action answers to a person, not a college role (parents, joining): only signed out and other people are tried. */
  personal?: boolean;
  /** The refusal is quiet (the page answers as if nothing happened); only the unchanged tables are checked. */
  quiet?: boolean;
  /** The action answers a refusal by sending the person to another page. */
  redirects?: boolean;
  /** The action only reads or prepares; the right person's form is not expected to write. */
  reads?: boolean;
  first?: (world: World) => Promise<unknown>;
  keep?: (world: World) => Promise<unknown>;
  call?: (run: Run, given: { institution: string; role: string; fields: Fields }) => Promise<unknown>;
};

export const people: Record<string, string> = {
  student: demoEmail("student"), student2: demoEmail("outsider"), faculty: demoEmail("faculty"), faculty2: demoEmail("replacement"), hod: demoEmail("hod"),
  admin: demoEmail("admin"), principal: demoEmail("principal"),
  hod2: "hod2.refusals@nexus.example.invalid", admin2: "admin2.refusals@nexus.example.invalid", transport: "transport.refusals@nexus.example.invalid",
  driver: "driver.refusals@nexus.example.invalid", rival: "rival.refusals@nexus.example.invalid", nobody: "nobody.refusals@nexus.example.invalid",
  student3: "student3.refusals@nexus.example.invalid",
};
export const rolesOf: Record<string, Role> = { student: "student", student2: "student", student3: "student", faculty: "faculty", faculty2: "faculty", hod: "hod", hod2: "hod",
  admin: "admin", admin2: "admin", principal: "principal", transport: "transport", driver: "driver", rival: "admin" };

/** A day this many days from now in the college's own time, and a local time on it. */
export const day = (offset: number) => new Date(Date.now() + 5.5 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);
export const at = (offset: number, time = "10:00") => `${day(offset)}T${time}`;

export async function prepare({ q, id }: World) {
  const add = async (key: string, name: string, posts: [string, Role, string | null][]) => {
    const account = `refusals-${key}-${randomUUID().slice(0, 8)}`;
    await q(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())`, [account, name, people[key]]);
    for (const [college, role, department] of posts) await q("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,$3,$4)", [college, account, role, department]);
    return account;
  };
  await add("hod2", "Hari Second Head", [[f.institution, "hod", f.otherDepartment]]);
  await add("admin2", "Anu Second Office", [[f.institution, "admin", null]]);
  await add("transport", "Tara Transport", [[f.institution, "transport", null]]);
  await add("driver", "Dinu Driver", [[f.institution, "driver", null]]);
  await add("student3", "Sam Third Student", [[f.institution, "student", null]]);
  await add("nobody", "Nila No College", []);
  const rival = await add("rival", "Raj Rival", [[f.otherInstitution, "student", null], [f.otherInstitution, "faculty", null], [f.otherInstitution, "hod", f.department],
    [f.otherInstitution, "admin", null], [f.otherInstitution, "principal", null], [f.otherInstitution, "transport", null], [f.otherInstitution, "driver", null]]);
  await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [f.otherInstitution, f.offering, rival]);
  id.nonce = randomUUID();
}

const revisionOf = async (q: World["q"], table: string, id: string) => String((await q<{ revision: number }>(`SELECT revision FROM ${table} WHERE id=$1`, [id]))[0].revision);
const pdf = (name: string) => new File([Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")], name, { type: "application/pdf" });
const tokenOf = (state: Record<string, unknown>) => String((state.preview as { token?: string } | undefined)?.token);
const routeSheet = ["Route code,Route name,Stop order,Stop name,Latitude,Longitude,Pickup time", "RF7,Refusal west,1,West Gate,12.24,76.6,07:00", "RF7,Refusal west,2,West Circle,12.25,76.61,07:15"].join("\n");
const fleet = ["bus,seats,capacity,route_code,route_name,direction,service_date,driver_email,stop_name,latitude,longitude,scheduled_time",
  ...["Gate,12.24,76.6,07:00", "Circle,12.25,76.61,07:15"].map(stop => `RF-9,40,40,RF9,Refusal north,inbound,${day(3)},${people.driver},${stop}`)].join("\n");
const week = () => new File(["Day,9:00-10:00,10:00-11:00\nMonday,Refusal Physics,\nTuesday,,Refusal Physics\n"], "week.csv", { type: "text/csv" });
let parentLink = "";
const linkOf = () => parentLink;
const busSheet = ["route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime", "RF2\tNorth\tFictional Driver\t9000044444\t\t\t1\tTess Fictional\tNorth Gate\t1st year\t7.45 AM"].join("\n");
export const newest = (table: string, key: string, where = "true", column = "id") => async ({ q, id }: World) => {
  const [row] = await q<Record<string, string>>(`SELECT ${column} AS id FROM ${table} WHERE institution_id=$1 AND ${where} ORDER BY ctid DESC LIMIT 1`, [f.institution]);
  if (!row) throw new Error(`Nothing was made in ${table}.`);
  id[key] = String(row.id);
};

/** Actions with nothing to refuse, each with its reason. */
export const noRefusalCase: Record<string, string> = {
  "actions/session.ts#signIn": "Open to someone signed out; wrong passwords and the lock are in tests/account-security.test.ts",
  "actions/session.ts#requestSignInCode": "Open to someone signed out; its limits are in tests/sign-in-code-resend.test.ts",
  "actions/session.ts#signInWithCode": "Open to someone signed out; the code itself is the check (tests/pilot-access.test.ts)",
  "actions/session.ts#signInWithGoogle": "Open to someone signed out; Google confirms the person",
  "actions/account-security.ts#finishSignIn": "Open to someone who has just given a password, email code or Google; the app's code is the check (tests/account-security.test.ts)",
  "actions/session.ts#signOut": "Ends only the caller's own session",
  "actions/session.ts#signOutEverywhere": "Ends only the caller's own sessions",
};

/** Operations whose refusals are tried elsewhere: the test, and the service it calls with the wrong people. An empty test: the reason says it all. */
export const triedElsewhere: Record<string, { reason: string; test?: string; calls?: string }> = {
  "actions/aura-agents.ts#decideAgentAction confirm": { reason: "Needs an agent's waiting draft", test: "tests/aura-agents-adapter.test.ts", calls: "decideAgentRun" },
  "actions/aura.ts#auraAction proposal": { reason: "The same service as preview, which has a case here; the request it belongs to", test: "tests/aura-authority.test.ts", calls: "prepareEventPlan" },
  "actions/aura.ts#auraAction retry-request": { reason: "Needs a failed request", test: "tests/aura-request-retry.test.ts", calls: "retryAuraRequest" },
  "actions/publications.ts#publicationAction save-index": { reason: "Needs an answer of the outside index", test: "tests/literature-index.test.ts", calls: "saveIndexResult" },
  "timetable/actions.ts#timetableAction bus-delay": { reason: "Needs a trip that ran late", test: "tests/bus-delay-decisions.test.ts", calls: "decideBusDelay" },
  "timetable/upload/actions.ts#timetableUploadAction undo": { reason: "Needs an uploaded week", test: "tests/timetable-upload.test.ts", calls: "undoUpload" },
  "actions/transport.ts#transportAction cancel-trip": { reason: "Refused for everyone: a trip is cancelled through a notice to its riders" },
};

/** A short way to write a case of an action that takes many operations: the operation is its name and goes with the form. */
export const on = (action: string) => (operation: string, as: string, form: Case["form"], more: Partial<Case> = {}): Case => ({ action, name: operation, as, ...more,
  form: typeof form === "function" ? async world => ({ operation, ...await form(world) }) : { operation, ...form } });

/** The first part of the table. The other files under tests/support/cases/ go on with the records it makes. */
export const firstCases: Case[] = [
  // Assignments
  { action: "actions/workflow.ts#workflow", name: "create", as: "faculty", others: ["faculty2"], makes: true, form: { operation: "create", offering: f.offering, title: "Loops", description: "Write three loops.", deadline: at(9), marks: "20", rubric: "" },
    keep: newest("assignment", "assignment") },
  { action: "actions/workflow.ts#workflow", name: "publish", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "publish", assignment: id.assignment }), keep: async () => undefined },
  { action: "actions/workflow.ts#workflow", name: "submit", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "submit", assignment: id.assignment, request: id.nonce, body: "for, while, do" }), keep: newest("submission", "submission") },
  { action: "actions/workflow.ts#workflow", name: "grade", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "grade", assignment: id.assignment, submission: id.submission, revision: "0", "is-draft": "false", marks: "15", feedback: "Good", reason: "" }) },
  // Catalogue and college set-up
  { action: "actions/catalog.ts#catalog", name: "add a course", as: "admin", makes: true, form: { operation: "course", name: "Refusal Studies", department: f.department } },
  { action: "actions/catalog.ts#catalog", name: "put a student on a class", as: "admin", form: ({ who }) => ({ operation: "add-roster", offering: f.offering, account: who.student3.id, "roster-role": "student" }), keep: async () => undefined },
  { action: "actions/catalog-retirement.ts#catalogRetirementAction", name: "retire a course", as: "admin", makes: true, form: { operation: "retire", target: `course|${f.otherDepartment}`, reason: "No longer taught" } },
  { action: "actions/course-details.ts#courseDetailsAction", name: "credits", as: "admin", also: ["hod"], makes: true, form: { course: f.course, credits: "4" } },
  { action: "actions/course-details.ts#offeringSeatsAction", name: "seats", as: "admin", also: ["hod"], makes: true, form: { offering: f.offering, seats: "60" } },
  { action: "actions/institution.ts#institution", name: "give a role", as: "admin", form: ({ who }) => ({ operation: "grant", account: who.faculty2.id, "grant-role": "driver" }) },
  { action: "actions/class-subjects.ts#classSubjectAction", name: "rename a subject", as: "hod", also: ["admin"], others: ["hod2"], makes: true, form: { operation: "rename", offering: f.offering, name: "Programming Basics", code: "EC101" } },
  // Attendance
  { action: "actions/attendance-exceptions.ts#exceptionAction", name: "request", as: "student", makes: true, form: { operation: "request", from: day(-2), to: day(-1), kind: "medical", reason: "Fever" }, keep: newest("attendance_exception", "exception") },
  { action: "actions/attendance-exceptions.ts#exceptionAction", name: "decide", as: "hod", others: ["hod2"], form: ({ id }) => ({ operation: "decide", exception: id.exception, decision: "approve", reason: "Seen the note" }) },
  { action: "actions/attendance-insights.ts#attendanceMinimumAction", name: "college minimum", as: "principal", also: ["admin", "hod"], makes: true, form: { percent: "80", revision: "0" } },
  { action: "actions/class-changes.ts#classChangeAction", name: "teaching-hour limit", as: "admin", form: ({ who }) => ({ operation: "teaching-limit", faculty: who.faculty.id, hours: "18" }) },
  // Cases, requests and notices
  { action: "actions/cases.ts#caseAction", name: "open", as: "student", also: ["faculty", "hod", "admin", "transport", "driver"], makes: true, form: { operation: "open", kind: "facility", title: "Broken light", body: "Room 2 is dark." }, keep: newest("case_record", "case") },
  { action: "actions/cases.ts#caseAction", name: "reply window", as: "admin", makes: true, form: { operation: "propose-window", hours: "48", reason: "Faster answers" } },
  { action: "actions/connected.ts#connected", name: "notice", as: "faculty", others: ["faculty2"], makes: true, form: { operation: "draft-notice", audience: `offering:${f.offering}`, title: "Lab moved", body: "Room 5 today." } },
  { action: "actions/connected.ts#connected", name: "ask the office", as: "student", makes: true, form: { operation: "create-request", description: "Please send a letter.", category: "enrollment_letter" }, keep: newest("service_request", "request") },
  { action: "actions/connected.ts#connected", name: "answer a request", as: "admin", form: ({ id }) => ({ operation: "advance-request", id: id.request, status: "in_progress" }) },
  // Adoption, approvals, automation
  { action: "actions/adoption.ts#adoptionAction", name: "training request", as: "faculty", also: ["hod", "admin", "principal", "transport"], makes: true, form: { operation: "request", body: "Show me the roll sheet." }, keep: newest("staff_support_request", "trainingRequest") },
  { action: "actions/adoption.ts#adoptionAction", name: "answer", as: "admin", form: ({ id }) => ({ operation: "answer", request: id.trainingRequest, answer: "On Friday." }) },
  { action: "actions/approvals.ts#approvalRuleAction", name: "lend an approval", as: "principal", also: ["hod"], form: ({ who }) => ({ operation: "rule-grant", kind: "policy", delegate: who.faculty.id, days: "10", reason: "Travel" }) },
  { action: "actions/automation.ts#automation", name: "quick alerts", as: "admin", makes: true, form: { operation: "quick-alerts", state: "off" } },
  // Careers
  { action: "opportunities/actions.ts#opportunityAction", name: "publish", as: "admin", makes: true, form: () => ({ operation: "publish", id: randomUUID(), kind: "internship", title: "Summer internship", sponsor: "Fictional Works", source: "https://example.com/apply", deadline: day(20), eligibility: "Any year", verified: "on" }), keep: newest("opportunity_listing", "listing") },
  { action: "actions/careers.ts#careersAction", name: "track", as: "student", form: ({ id }) => ({ operation: "track", listing: id.listing }) },
  { action: "actions/careers.ts#careersAction", name: "add a skill", as: "student", makes: true, form: { operation: "skill-add", skill: "Soldering" }, keep: newest("career_skill_target", "skill") },
  { action: "actions/careers.ts#careersAction", name: "remove a skill", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "skill-remove", target: id.skill }) },

  // Self-study tools: each student's own
  { action: "actions/learning-tools.ts#conceptAction", name: "add a concept", as: "student", makes: true, form: { operation: "concept-add", title: "Ohm's law" }, keep: newest("concept", "concept") },
  { action: "actions/learning-tools.ts#conceptAction", name: "edit a concept", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "concept-edit", concept: id.concept, title: "Ohm" }) },
  { action: "actions/learning-tools.ts#hubAction", name: "add a collection", as: "student", makes: true, form: { operation: "collection-add", name: "Exam week" }, keep: newest("knowledge_collection", "collection") },
  { action: "actions/learning-tools.ts#hubAction", name: "rename a collection", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "collection-rename", collection: id.collection, name: "Finals" }) },
  { action: "actions/learning-tools.ts#suggestionAction", name: "correct a suggestion", as: "student", others: ["student2"], first: async ({ q, who, id }) => {
    const [row] = await q<{ id: string }>("INSERT INTO recommendation_correction (institution_id,student_id,kind,input_key) VALUES ($1,$2,'understood',$3) RETURNING id", [f.institution, who.student.id, `outcome:${f.offering}`]);
    id.correction = row.id;
  }, form: ({ id }) => ({ operation: "undo", correction: id.correction }) },
  { action: "actions/learning.ts#learningAction", name: "add a goal", as: "student", makes: true, form: { operation: "goal-add", title: "Pass maths" }, keep: newest("learning_goal", "goal") },
  { action: "actions/learning.ts#learningAction", name: "finish a goal", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "goal-done", goal: id.goal }) },
  { action: "actions/learning.ts#learningAction", name: "plan a study block", as: "student", makes: true, form: { operation: "plan-add", day: day(3), start: "17:00", minutes: "30", topic: "Loops" }, keep: newest("study_block", "block") },
  { action: "actions/learn-tutor.ts#planMoveAction", name: "move a study block", as: "student", others: ["student2"], form: ({ id }) => ({ block: id.block, day: day(4), start: "18:00" }) },
  { action: "actions/portfolio-order.ts#portfolioOrderAction", name: "order", as: "student", others: ["student2"], first: async ({ q, who, id }) => {
    const [row] = await q<{ id: string }>("INSERT INTO certificate (institution_id,student_id,kind,body,sources,state,drafted_by,issued_at,issued_by,verification_code) VALUES ($1,$2,'bonafide','Fictional','[]','issued',$3,now(),$3,'ABCDEF012345') RETURNING id", [f.institution, who.student.id, who.admin.id]);
    id.certificate = row.id;
    await q("INSERT INTO portfolio_item (institution_id,student_id,source,source_id) VALUES ($1,$2,'certificate',$3)", [f.institution, who.student.id, row.id]);
  }, form: ({ id }) => ({ order: [`certificate:${id.certificate}`] }) },
  { action: "actions/passport.ts#passportAction", name: "issue", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "issue", purpose: "Internship", days: "30", showName: "yes", item: [`certificate:${id.certificate}`], request: randomUUID() }), keep: newest("skill_passport", "passport") },
  { action: "actions/passport.ts#passportAction", name: "revoke", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "revoke", passport: id.passport }) },
  { action: "actions/vtu-results.ts#resultsAction", name: "save", as: "student", makes: true, form: { operation: "save", semester: "1", course_code: "21EC11", course_name: "Basics", credits: "4", internal_marks: "40", external_marks: "42" }, keep: newest("student_result_entry", "result") },
  { action: "actions/vtu-results.ts#resultsAction", name: "last date for a revaluation", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "review-date", result: id.result, last_day: day(9) }) },
  { action: "actions/vtu-results.ts#resultsAction", name: "marks after a revaluation", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "review-marks", result: id.result, external_marks: "10" }) },
  { action: "actions/vtu-results.ts#resultsAction", name: "next try", as: "student", others: ["student2"], first: ({ q, id }) => q("UPDATE student_result_entry SET external_marks=10 WHERE id=$1", [id.result]), form: ({ id }) => ({ operation: "try", entry: id.result, attempt: "2", internal_marks: "40", external_marks: "12" }) },
  { action: "actions/vtu-results.ts#resultsAction", name: "remove", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "remove", entry: id.result }) },
  { action: "actions/degree-records.ts#degreeRecordAction", name: "add", as: "student", makes: true, form: { operation: "add", kind: "activity", title: "Blood donation camp", organisation: "NSS", started_on: day(-20), points: "5", category: "nss", proof: pdf("camp.pdf") } },
  // Course work
  { action: "actions/courses.ts#courseAction", name: "add material", as: "faculty", also: ["hod", "admin", "principal"], others: ["faculty2"], makes: true, form: { operation: "resource-add", offering: f.offering, title: "Notes", file: pdf("notes.pdf") }, keep: newest("course_resource", "resource") },
  { action: "actions/courses.ts#courseAction", name: "withdraw material", as: "faculty", also: ["hod", "admin", "principal"], others: ["faculty2"], form: ({ id }) => ({ operation: "resource-withdraw", resource: id.resource }) },
  { action: "actions/course-tutor.ts#tutorAction", name: "forget a question", as: "student", others: ["student2"], first: async ({ q, who, id }) => {
    [{ id: id.question }] = await q<{ id: string }>("INSERT INTO tutor_question (institution_id,account_id,role,offering_id,kind,question,citations) VALUES ($1,$2,'student',$3,'question','What is a loop?','[]') RETURNING id", [f.institution, who.student.id, f.offering]);
  }, form: ({ id }) => ({ operation: "forget", question: id.question }) },
  { action: "actions/course-tutor.ts#tutorAction", name: "guided questions", as: "faculty", others: ["faculty2"], makes: true, form: { operation: "guided-create", offering: f.offering, topic: "Loops", intro: "", count: "1", "s0-prompt": "Why loop?", "s0-hint": "Repeat", "s0-p0-label": "Repeats", "s0-p0-phrases": "repeat, again" } },
  { action: "actions/course-file.ts#courseFileAction", name: "sign", as: "hod", others: ["hod2"], makes: true, redirects: false, form: { offering: f.offering, note: "Checked" } },
  { action: "actions/quizzes.ts#quizAction", name: "create", as: "faculty", others: ["faculty2"], makes: true, form: { operation: "create", offering: f.offering, title: "Quick check", count: "1", "q0-prompt": "2+2?", "q0-option0": "4", "q0-option1": "5", "q0-answer": "0", "q0-explanation": "Add." }, keep: newest("practice_quiz", "quiz") },
  { action: "actions/quiz-topics.ts#quizTopicAction", name: "topic", as: "faculty", others: ["faculty2"], first: async ({ q, who }) => { await q("INSERT INTO bank_question (institution_id,owner_id,department_id,topic) VALUES ($1,$2,$3,'Sums')", [f.institution, who.faculty.id, f.department]); }, form: ({ id }) => ({ quiz: id.quiz, position: "1", topic: "Sums" }) },
  { action: "actions/quizzes.ts#quizAction", name: "publish", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "publish", quiz: id.quiz }), keep: async () => undefined },
  { action: "actions/quizzes.ts#quizAction", name: "attempt", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "attempt", quiz: id.quiz, offering: f.offering, count: "1", a0: "1" }), keep: async () => undefined },
  { action: "actions/discussions.ts#discussionAction", name: "start", as: "student", also: ["faculty"], others: ["student2", "faculty2"], makes: true, form: { operation: "start", offering: f.offering, title: "Doubt", body: "How do loops end?" }, keep: newest("course_discussion", "thread") },
  { action: "actions/discussions.ts#discussionAction", name: "hide", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "hide", post: id.thread, reason: "Off topic" }) },
  { action: "actions/outcomes.ts#outcomesAction", name: "programme outcome", as: "admin", makes: true, form: { operation: "programme", code: "PO1", statement: "Engineering knowledge" }, keep: newest("programme_outcome", "po") },
  { action: "actions/outcomes.ts#outcomesAction", name: "course outcome", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "propose", course: f.course, code: "CO1", statement: "Write loops", po: [id.po], [`level:${id.po}`]: "2" }), keep: newest("course_outcome", "outcome") },
  { action: "actions/outcomes.ts#outcomesAction", name: "approve an outcome", as: "hod", others: ["hod2"], form: ({ id }) => ({ operation: "decide", outcome: id.outcome, decision: "approved", reason: "Clear" }), keep: async () => undefined },
  { action: "actions/learning-tools.ts#recoveryAction", name: "tag a quiz", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "tag", quiz: id.quiz, outcome: id.outcome }), first: async ({ q, id }) => { await q("UPDATE practice_quiz SET published_at=NULL WHERE id=$1", [id.quiz]); } },
  { action: "actions/learning.ts#revisionAction", name: "schedule revision", as: "student", others: ["student2"], first: async ({ q, id }) => { await q("UPDATE practice_quiz SET published_at=now() WHERE id=$1", [id.quiz]); }, form: ({ id }) => ({ evidence: `quiz:${id.quiz}`, day: day(5), start: "17:00", minutes: "30" }) },
  { action: "actions/internal-marks.ts#internalMarksAction", name: "add an assessment", as: "faculty", others: ["faculty2"], makes: true, form: { operation: "marks-start", offering: f.offering, name: "IA 1", max_marks: "50", weight: "20" }, keep: newest("internal_assessment", "assessment") },
  { action: "actions/internal-marks.ts#internalMarksAction", name: "enter marks", as: "faculty", others: ["faculty2"], form: ({ id, who }) => ({ operation: "marks-save", assessment: id.assessment, [`m:${who.student.id}`]: "33" }) },
  { action: "actions/lab-records.ts#labRecordAction", name: "lab scheme", as: "faculty", others: ["faculty2"], makes: true, form: { operation: "lab-scheme", offering: f.offering, conduct_max: "10", record_max: "10", viva_max: "5" } },
  { action: "actions/cie.ts#cieAction", name: "propose", as: "faculty", also: ["admin", "hod"], others: ["faculty2"], makes: true, form: { operation: "cie-propose", offering: f.offering, "c0-name": "IA 1", "c0-kind": "written_test", "c0-max": "50", "c0-weight": "100" }, keep: newest("cie_plan", "cie") },
  { action: "actions/cie.ts#cieAction", name: "decide", as: "hod", others: ["hod2"], form: ({ id }) => ({ operation: "cie-decide", plan: id.cie, decision: "approved" }) },
  { action: "actions/see-eligibility.ts#eligibilityAction", name: "scheme values", as: "admin", also: ["hod"], makes: true, form: { operation: "rule-save", scheme: f.scheme, revision: "1", cie_max_marks: "50", cie_min_percent: "40", attendance_min_percent: "85", condonation_floor_percent: "75" } },
  { action: "actions/see-eligibility.ts#eligibilityAction", name: "review", as: "hod", others: ["hod2"], first: async ({ q, id, who }) => {
    [{ id: id.condonation }] = await q<{ id: string }>("INSERT INTO attendance_condonation (institution_id,offering_id,student_id,requested_by,requester_role,reason,attendance_percent) VALUES ($1,$2,$3,$3,'student','Hospital stay',80) RETURNING id", [f.institution, f.offering, who.student.id]);
  }, form: ({ id }) => ({ operation: "condonation-review", condonation: id.condonation, decision: "recommend", reason: "Papers seen" }) },
  // Timetable and attendance
  { action: "clubverse/booking/actions.ts#resourceAction", name: "add a room", as: "admin", makes: true, form: { operation: "create", name: "Refusal Hall", kind: "room", location: "Block A", capacity: "60", instructions: "Ask the office" }, keep: newest("campus_resource", "room") },
  { action: "timetable/actions.ts#timetableAction", name: "add a class", as: "admin", form: ({ id, who }) => ({ operation: "draft", teaching: `${f.offering}|${who.faculty.id}`, room: id.room, start: at(6, "10:00"), end: at(6, "11:00"), weeks: "1" }), keep: newest("class_session", "session") },
  { action: "timetable/actions.ts#timetableAction", name: "publish a class", as: "admin", form: ({ id }) => ({ operation: "publish", session: id.session, revision: "0" }), keep: async () => undefined },
  { action: "timetable/actions.ts#timetableAction", name: "propose a time", as: "faculty", others: ["faculty2"], form: async ({ id, q }) => ({ operation: "propose-time", session: id.session, revision: await revisionOf(q, "class_session", id.session), start: at(6, "14:00"), end: at(6, "15:00"), reason: "Seminar" }) },
  { action: "actions/onboarding.ts#recordHeldClassAction", name: "record a held class", as: "faculty", others: ["faculty2"], makes: true, form: { offering: f.offering, date: day(-1), start: "09:00", end: "10:00" }, keep: newest("class_session", "held") },
  { action: "attendance/actions.ts#rollSheetAction", name: "save attendance", as: "faculty", others: ["faculty2"], quiet: true, form: async ({ id, who, q }) => ({ step: "save", session: id.held, revision: await revisionOf(q, "class_session", id.held), confirmed: "1.1.0", reason: "",
    roll: [who.student.id, who.student3.id], absent: [who.student3.id] }) },
  { action: "timetable/grid/actions.ts#timetableGridAction", name: "periods", as: "admin", also: ["hod", "principal"], makes: true, form: { operation: "periods", label: ["1"], start: ["09:00"], end: ["10:00"], kind: ["class"] } },
  { action: "timetable/upload/actions.ts#timetableUploadAction", name: "hand over classes", as: "admin", also: ["hod", "principal"], first: async ({ q, id }) => { await q("UPDATE class_session SET teacher_pending='A. Teacher' WHERE id=$1", [id.session]); }, form: ({ who }) => ({ operation: "hand-over", name: "A. Teacher", teacher: who.faculty2.id }) },
  // Leave
  { action: "actions/leave.ts#leaveAction", name: "request", as: "faculty", makes: true, form: { operation: "request", kind: "Casual leave", from: day(8), to: day(8), reason: "Family function" }, keep: newest("staff_leave", "leave") },
  { action: "actions/leave.ts#leaveAction", name: "decide", as: "hod", others: ["hod2"], form: ({ id }) => ({ operation: "decide", leave: id.leave, decision: "approve", note: "" }) },
  { action: "actions/leave.ts#leaveAction", name: "rules", as: "principal", also: ["admin"], makes: true, form: { operation: "policy", revision: "0", after: "5", kinds: "Casual leave\nEarned leave" } },
  // College planning
  { action: "actions/planning.ts#planningAction", name: "calendar entry", as: "admin", makes: true, form: { operation: "calendar-add", title: "Founders day", kind: "event", from: day(30), to: day(30) }, keep: newest("calendar_entry", "entry") },
  { action: "actions/planning.ts#planningAction", name: "withdraw a calendar entry", as: "admin", form: ({ id }) => ({ operation: "calendar-withdraw", entry: id.entry }) },
  { action: "actions/planning.ts#planningAction", name: "suspend an account", as: "admin", form: ({ who }) => ({ operation: "suspend", account: who.student2.id, reason: "Test" }) },
  { action: "actions/planning.ts#planningAction", name: "own profile", as: "student", makes: true, form: { operation: "profile-save", bio: "Hello", interests: "music", visibility: "teachers" } },
  { action: "actions/planning.ts#planningAction", name: "policy", as: "admin", makes: true, form: { operation: "policy-draft", kind: "attendance", title: "Attendance rule", audience: "everyone", body: "Be present.", threshold: "85" }, keep: newest("policy", "policy") },
  { action: "actions/planning.ts#planningAction", name: "decide a policy", as: "principal", form: ({ id }) => ({ operation: "policy-decide", policy: id.policy, version: "1", decision: "approve", reason: "Agreed" }) },
  { action: "actions/planning.ts#planningAction", name: "keep period", as: "admin", makes: true, form: { operation: "retention-period", recordClass: "search_recent", days: "30", reason: "Shorter" } },
  { action: "actions/indicators.ts#indicatorsAction", name: "propose", as: "admin", also: ["principal"], makes: true, form: { operation: "indicators-propose", "use:attendance": "on", "target:attendance": "85" }, keep: newest("cohort_indicator_set", "indicators") },
  { action: "actions/indicators.ts#indicatorsAction", name: "decide", as: "principal", form: ({ id }) => ({ operation: "indicators-decide", set: id.indicators, decision: "approved", reason: "Fine" }) },
  { action: "actions/oversight.ts#oversightAction", name: "improvement plan", as: "admin", also: ["hod"], makes: true, form: { operation: "plan-draft", title: "Better labs", purpose: "More kits", starts: day(1), ends: day(90), goal1: "Buy kits", target1: "20 kits" }, keep: newest("improvement_plan", "plan") },
  { action: "actions/oversight.ts#oversightAction", name: "decide a plan", as: "principal", form: ({ id }) => ({ operation: "plan-decide", plan: id.plan, revision: "1", decision: "approve", reason: "Yes" }) },
  { action: "actions/leadership.ts#leadershipAction", name: "agreement", as: "admin", makes: true, form: { operation: "agreement-record", partner: "Fictional Works", purpose: "Internships", starts: day(1), ends: day(300), remind_days: "30" }, keep: newest("partnership_agreement", "agreement") },
  { action: "actions/leadership.ts#leadershipAction", name: "decide an agreement", as: "principal", form: ({ id }) => ({ operation: "agreement-decide", agreement: id.agreement, decision: "approve", reason: "Good" }) },
  { action: "actions/resource-use.ts#resourceUseAction", name: "record", as: "admin", makes: true, form: { operation: "resource-record", building: "Block A", month: day(-40).slice(0, 7), resource: "electricity", quantity: "1200", source_kind: "bill", source_ref: "B-1", read_on: day(-5) }, keep: newest("resource_entry", "reading") },
  { action: "actions/procurement.ts#procurementAction", name: "ask to buy", as: "faculty", also: ["hod", "admin", "principal"], makes: true, form: { operation: "request", department: f.department, item: "Multimeters", quantity: "10", purpose: "Lab", needed_by: day(40) }, keep: newest("procurement_request", "purchase") },
  { action: "actions/procurement.ts#procurementAction", name: "vendor proposal", as: "admin", form: ({ id }) => ({ operation: "proposal", request: id.purchase, vendor: "Fictional Supplies", amount: "9000", delivery_days: "10", note: "ok" }) },
  // Money
  { action: "actions/finance.ts#financeAction", name: "record an invoice", as: "admin", makes: true, form: { operation: "invoice-record", vendor: "Fictional Supplies", number: "INV-1", description: "Kits", amount: "9000", invoiceDate: day(-3), due: day(20) }, keep: newest("finance_invoice", "invoice") },
  { action: "actions/finance.ts#financeAction", name: "approve an invoice", as: "principal", form: ({ id }) => ({ operation: "invoice-approve", invoice: id.invoice, expected: "1", note: "Checked and fine" }) },
  { action: "actions/scholarships.ts#scholarshipAction", name: "post", as: "admin", makes: true, form: { operation: "post", name: "Merit award", sponsor: "Fictional Trust", summary: "For all", min_semester: "1", max_semester: "8", closes_on: day(30) }, keep: newest("scholarship_scheme", "scheme") },
  { action: "actions/scholarships.ts#scholarshipAction", name: "apply", as: "student", form: ({ id }) => ({ operation: "apply", scheme: id.scheme, statement: "Please consider me." }), keep: newest("scholarship_application", "application") },
  { action: "actions/scholarships.ts#scholarshipAction", name: "withdraw", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "withdraw", application: id.application }) },
  // Rooms, equipment, library
  { action: "actions/operations.ts#operationsAction", name: "add a book", as: "admin", makes: true, form: { operation: "holding", title: "Circuits", author: "A. Writer", copies: "3" }, keep: newest("library_item", "book") },
  { action: "actions/operations.ts#operationsAction", name: "lend", as: "admin", form: ({ id, who }) => ({ operation: "issue", item: `book:${id.book}`, borrower: who.student.id, due: day(10) }), keep: newest("custody_loan", "loan") },
  { action: "actions/operations.ts#operationsAction", name: "renew", as: "student", also: ["admin"], others: ["student2"], form: ({ id }) => ({ operation: "renew", loan: id.loan }) },
  { action: "actions/operations.ts#operationsAction", name: "book a room", as: "faculty", also: ["hod", "transport", "driver"], form: ({ id }) => ({ operation: "book", room: id.room, purpose: "Workshop", start: at(12), minutes: "60" }), keep: newest("facility_booking", "booking") },
  { action: "actions/operations.ts#operationsAction", name: "cancel a booking", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "cancel", booking: id.booking }) },
  { action: "clubverse/booking/actions.ts#resourceAction", name: "add equipment", as: "admin", makes: true, form: { operation: "create", name: "Refusal Scope", kind: "equipment", location: "Block A", capacity: "1", instructions: "Ask" }, keep: newest("campus_resource", "scope", "kind='equipment'") },
  { action: "actions/equipment.ts#equipmentAction", name: "ask for equipment", as: "faculty", also: ["hod", "transport", "driver"], form: ({ id }) => ({ operation: "request", item: id.scope, purpose: "Demo", from: day(3), to: day(4) }), keep: newest("equipment_request", "equipment") },
  { action: "actions/equipment.ts#equipmentAction", name: "cancel", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "cancel", request: id.equipment }) },
  { action: "actions/department-labs.ts#departmentLabAction", name: "give a lab to a department", as: "admin", form: ({ id }) => ({ operation: "assign", resource: id.room, department: f.department }), keep: async () => undefined },
  { action: "actions/department-labs.ts#departmentLabAction", name: "ask for a lab", as: "hod", others: ["hod2"], form: ({ id }) => ({ operation: "request", room: id.room, offering: f.offering, purpose: "Practical", repeat: "once", first_on: day(9), last_on: day(9), starts: "10:00", minutes: "60" }), keep: newest("lab_allocation", "allocation") },
  { action: "actions/desk.ts#deskAction", name: "lab item", as: "admin", form: ({ id }) => ({ operation: "lab-item", lab: id.room, name: "Oscilloscope" }) },

  // AURA: only fixed rules answer here, no provider is called
  { action: "aura/ask/actions.ts#askQuestion", name: "ask", as: "student", also: ["faculty", "hod", "principal", "admin", "transport", "driver"], makes: true, form: () => ({ q: "attendance rule", id: randomUUID() }) },
  { action: "actions/aura.ts#quickLookup", name: "look up", as: "student", also: ["faculty"], makes: true, form: () => ({ lookup: "My timetable", nonce: randomUUID() }) },
  { action: "actions/aura.ts#auraAction", name: "ask", as: "student", also: ["faculty", "hod", "principal", "admin"], makes: true, form: () => ({ operation: "ask", message: "My timetable", nonce: randomUUID() }) },
  { action: "actions/aura-agents.ts#runAgentAction", name: "run", as: "student", makes: true, form: { agent: "club-discovery" }, keep: newest("aura_agent_run", "agentRun") },
  { action: "actions/aura-agents.ts#decideAgentAction", name: "cancel", as: "student", others: ["student2"], first: async ({ q, id }) => { await q("UPDATE aura_agent_run SET state='awaiting_confirmation',draft='{}',mode='deterministic' WHERE id=$1", [id.agentRun]); },
    form: ({ id }) => ({ operation: "cancel", run: id.agentRun, agent: "club-discovery" }) },
  { action: "actions/aura-platform.ts#spendAction", name: "limit", as: "admin", makes: true, form: { operation: "set-cap", feature: "all", period: "day", usd: "1" } },
  { action: "actions/aura-platform.ts#evaluationAction", name: "run the checks", as: "admin", also: ["principal"], makes: true, form: {} },
  { action: "actions/aura-platform.ts#agentSettingAction", name: "switch an agent off", as: "admin", makes: true, form: { agent: "club-discovery", state: "off", reason: "Exam week" } },
  { action: "actions/academic-assistant.ts#academicAssistant", name: "explain a topic", as: "student", makes: true, reads: true, form: { operation: "tutor", topic: "loops", request: "What is a loop?" } },
  // Clubs
  { action: "actions/clubverse.ts#clubAction", name: "propose a club", as: "student", also: ["faculty"], makes: true, form: { operation: "draft", name: "Refusal Robotics", purpose: "Build robots", rules: "Be kind", category: "technical", joining: "open", audience: "campus" }, keep: newest("club_proposal", "club") },
  { action: "actions/clubverse.ts#clubAction", name: "send a proposal", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "proposal", id: id.club, revision: "0", next: "submitted" }), keep: async ({ q, id, who }) => {
    await q("UPDATE club_proposal SET state='approved' WHERE id=$1", [id.club]);
    if (!(await q("SELECT 1 FROM club WHERE id=$1", [id.club])).length) await q("INSERT INTO club (institution_id,id,state) VALUES ($1,$2,'active')", [f.institution, id.club]);
    await q("INSERT INTO club_member (institution_id,club_id,account_id,state) VALUES ($1,$2,$3,'active') ON CONFLICT DO NOTHING", [f.institution, id.club, who.student.id]);
    await q("INSERT INTO club_grant (institution_id,club_id,account_id,kind) SELECT $1,$2,$3,'lead' WHERE NOT EXISTS (SELECT 1 FROM club_grant WHERE club_id=$2)", [f.institution, id.club, who.student.id]);
  } },
  { action: "actions/clubverse.ts#clubAction", name: "suspend a club", as: "admin", form: ({ id }) => ({ operation: "club-state", club: id.club, next: "suspended" }) },
  { action: "actions/clubverse.ts#clubAction", name: "draft an event", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "event-draft", club: id.club, title: "Robot day", location: "Hall", requirements: "None", audience: "eligible", starts: at(10), ends: at(10, "12:00"), capacity: "30" }), keep: newest("club_event", "event") },
  { action: "actions/club-events.ts#clubEventAction", name: "club notice", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "notice", club: id.club, title: "Meet", body: "At five", audience: "members", expires: day(9) }) },
  { action: "actions/club-finance.ts#clubFinanceAction", name: "ask for money", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "finance-request", club: id.club, kind: "budget", title: "Motors", purpose: "Ten motors", amount: "1500" }), keep: newest("club_finance_request", "clubMoney") },
  { action: "actions/club-finance.ts#clubFinanceAction", name: "decide money", as: "admin", form: ({ id }) => ({ operation: "finance-review", club: id.club, id: id.clubMoney, decision: "approved", reason: "Fine" }) },
  { action: "actions/club-governance.ts#clubGovernanceAction", name: "recognition rules", as: "admin", makes: true, form: { operation: "recognition-policy", requirements: "Two founders", minimum: "2", elections: "no" } },
  { action: "actions/club-projects.ts#clubProjectAction", name: "project", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "project-create", club: id.club, kind: "project", title: "Arm", purpose: "Lift", ends: day(40) }) },
  { action: "actions/club-records.ts#clubRecordAction", name: "meeting", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "club-meeting", club: id.club, title: "Plan", starts: at(5), location: "Room 2", agenda: "Budget" }) },
  { action: "actions/club-records.ts#affiliateOfficeAction", name: "community", as: "admin", makes: true, form: { operation: "open-affiliate-community", kind: "alumni", title: "Alumni", purpose: "Stay in touch", notice: "Be kind" }, keep: newest("club_affiliate_community", "community") },
  { action: "actions/club-records.ts#affiliateMemberAction", name: "join a community", as: "nobody", role: "student", personal: true, others: ["rival", "student2"], first: async ({ q, who }) => {
    await q("INSERT INTO club_community_affiliation (institution_id,account_id,kind,office_reference,verified_by,expires_at) VALUES ($1,$2,'alumni','R-1',$3,now()+interval '30 days')", [f.institution, who.nobody.id, who.admin.id]);
  }, form: ({ id }) => ({ institution: f.institution, community: id.community, operation: "affiliate-join" }) },
  { action: "clubverse/checkin/actions.ts#checkinAction", name: "check in", as: "student2", also: [], others: ["student3"], first: async ({ q, who, id }) => {
    await q("UPDATE club_event SET state='in_progress',published_at=now(),starts_at=now()-interval '1 hour',ends_at=now()+interval '2 hours' WHERE id=$1", [id.event]);
    await q("INSERT INTO club_registration (institution_id,event_id,account_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [f.institution, id.event, who.student2.id]);
  }, form: async ({ id }) => ({ event: id.event, code: await (await import("../../lib/club-checkin")).checkinCode(f.institution, id.event) ?? "" }) },
  { action: "actions/department-oversight.ts#departmentClubAction", name: "note to a club", as: "hod", others: ["hod2"], first: async ({ q, id, who }) => {
    await q("INSERT INTO club_department (institution_id,club_id,department_id,linked_by) VALUES ($1,$2,$3,$4)", [f.institution, id.club, f.department, who.admin.id]);
  }, form: ({ id }) => ({ operation: "note", club: id.club, kind: "note", body: "Well done" }) },
  { action: "actions/productions.ts#productionAction", name: "production", as: "student", others: ["student2"], first: async ({ q, id }) => { await q("UPDATE club_proposal SET category_id='creative' WHERE id=$1", [id.club]); },
    form: ({ id }) => ({ operation: "production", club: id.club, title: "Play", summary: "A short play", venue: "Hall", performs: at(30) }) },
  { action: "actions/volunteering.ts#volunteeringAction", name: "activity", as: "admin", makes: true, form: ({ who }) => ({ operation: "activity-publish", title: "Tree planting", description: "Plant trees", location: "Lake", starts: day(0), ends: day(20), coordinator: who.faculty.id }), keep: newest("service_activity", "activity") },
  { action: "actions/volunteering.ts#volunteeringAction", name: "close an activity", as: "admin", also: ["faculty"], others: ["faculty2"], form: ({ id }) => ({ operation: "activity-close", activity: id.activity }) },
  // Sports
  { action: "actions/sports.ts#sportsAction", name: "team", as: "admin", makes: true, form: { operation: "team", sport: "Chess", name: "Refusal Knights" }, keep: newest("sport_team", "team") },
  { action: "actions/sports.ts#sportsAction", name: "tournament", as: "admin", makes: true, form: { operation: "tournament", name: "Refusal Cup", sport: "Chess", level: "intercollege", format: "league", starts_on: day(15), ends_on: day(18) }, keep: newest("sport_tournament", "tournament") },
  { action: "actions/sports-travel.ts#sportsTravelAction", name: "ask to travel", as: "faculty", others: ["faculty2"], first: async ({ q, id, who }) => {
    await q("UPDATE sport_team SET coach_id=$2 WHERE id=$1", [id.team, who.faculty.id]);
    await q("INSERT INTO tournament_entry (institution_id,tournament_id,team_id) VALUES ($1,$2,$3)", [f.institution, id.tournament, id.team]);
    await q("INSERT INTO team_player (institution_id,team_id,student_id,state,decided_at) VALUES ($1,$2,$3,'selected',now())", [f.institution, id.team, who.student.id]);
  }, form: ({ id }) => ({ operation: "request", entry: `${id.team}|${id.tournament}`, destination: "Fictional City", purpose: "Cup", departs: at(14), returns: at(19) }) },
  { action: "actions/department-oversight.ts#sportOversightAction", name: "review", as: "hod", others: ["hod2"], first: async ({ q, id, who }) => {
    const [venue] = [{ id: id.room }];
    await q("INSERT INTO sport_venue (institution_id,resource_id,venue_type) VALUES ($1,$2,'court')", [f.institution, venue.id]);
    await q("UPDATE sport_team SET department_id=$2 WHERE id=$1", [id.team, f.department]);
    [{ id: id.training }] = await q<{ id: string }>("INSERT INTO team_training (institution_id,team_id,venue_id,slot,created_by) VALUES ($1,$2,$3,tstzrange(now()+interval '5 days',now()+interval '5 days 1 hour'),$4) RETURNING id", [f.institution, id.team, venue.id, who.faculty.id]);
  }, form: ({ id }) => ({ operation: "review", kind: "training", id: id.training, department: f.department, decision: "reviewed" }) },
  // Research
  { action: "actions/research-calls.ts#researchCallAction", name: "post a call", as: "hod", others: ["hod2"], makes: true, form: { operation: "post", department: f.department, kind: "funding", title: "Seed fund", sponsor: "Fictional Trust", summary: "Small grants", deadline: day(30) }, keep: newest("research_call", "call") },
  { action: "actions/research-calls.ts#researchCallAction", name: "interest", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "interest", call: id.call }) },
  { action: "actions/research-feeds.ts#researchFeedAction", name: "add a feed", as: "hod", also: ["admin"], others: ["hod2"], makes: true, form: { operation: "feed-add", department: f.department, label: "Calls", url: "https://example.com/feed.xml" } },
  { action: "actions/research-grants.ts#grantAction", name: "funder call", as: "admin", makes: true, form: { operation: "call-create", funder: "Fictional Trust", title: "Grant round", closes: day(40), max: "100000" }, keep: newest("grant_call", "grantCall") },
  { action: "actions/research-grants.ts#grantAction", name: "apply", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "create", call: id.grantCall, department: f.department, title: "Sensors", summary: "Cheap sensors" }) },
  { action: "actions/research-openings.ts#researchOpeningAction", name: "open to students", as: "hod", others: ["hod2"], first: async ({ q, id, who }) => {
    [{ id: id.project }] = await q<{ id: string }>("INSERT INTO research_project (institution_id,department_id,lead_id,title,summary,state,disclosure,decided_by,decision_reason) VALUES ($1,$2,$3,'Sensors','Cheap sensors','approved','institution',$4,'Good') RETURNING id", [f.institution, f.department, who.faculty.id, who.hod.id]);
  }, form: ({ id }) => ({ operation: "publish", project: id.project, expected: "0", title: "Join us", summary: "Help build", deadline: day(20) }) },
  { action: "actions/research-teams.ts#researchTeamAction", name: "team", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "create", project: id.project, title: "Sensor team", capacity: "4" }), keep: async ({ q, who, id }) => {
    await q("INSERT INTO research_team_member (institution_id,project_id,student_id) VALUES ($1,$2,$3)", [f.institution, id.project, who.student.id]);
  } },
  { action: "actions/research-records.ts#researchRecordAction", name: "experiment", as: "faculty", also: ["student"], others: ["faculty2", "student2"], form: ({ id }) => ({ operation: "experiment-start", project: id.project, title: "Run 1", method: "Measure", materials: "Meter", observations: "None yet", evidence: "Notebook page 1" }) },
  { action: "actions/research-references.ts#researchReferenceAction", name: "reference", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "add", project: id.project, citation: "A. Writer, 2024", link: "" }) },
  { action: "actions/publications.ts#publicationAction", name: "add", as: "faculty", also: ["hod"], others: ["faculty2", "hod2"], makes: true, form: { operation: "add", department: f.department, kind: "article", title: "On sensors", authors: "Rao, Riya", year: "2025", venue: "Fictional Journal", identifier: "https://example.com/paper", access: "open", sharing: "department", source: "author", sourceNote: "" } },
  { action: "actions/training.ts#trainingAction", name: "nominate", as: "hod", others: ["hod2"], form: ({ who }) => ({ department: f.department, title: "Lab safety", target: day(30), hours: "6", faculty: [who.faculty.id] }) },
  { action: "actions/faculty-collaboration.ts#collaborationAction", name: "share", as: "faculty", others: ["faculty2"], form: ({ id, who }) => ({ operation: "share", item: `project:${id.project}`, collaborator: who.faculty2.id, note: "Please read" }), keep: newest("collaboration_share", "share") },
  { action: "actions/faculty-communities.ts#facultyGroupAction", name: "group", as: "faculty", makes: true, form: { operation: "create", name: "Lab teachers", purpose: "Share ideas" }, keep: newest("faculty_group", "group") },
  { action: "actions/faculty-communities.ts#facultyGroupAction", name: "invite", as: "faculty", others: ["faculty2"], form: ({ id, who }) => ({ operation: "invite", group: id.group, invitee: who.faculty2.id }) },
  // Industry, alumni, startups, innovation
  { action: "actions/industry.ts#industryAction", name: "partner", as: "admin", makes: true, form: { operation: "partner-add", name: "Fictional Works", note: "" } },
  { action: "actions/employers.ts#employerAction", name: "employer", as: "admin", makes: true, form: { operation: "create", name: "Fictional Works", sector: "Power", contactName: "A. Person", contactEmail: "a.person@example.com", contactPhone: "" } },
  { action: "actions/ventures.ts#ideaAction", name: "idea", as: "student", also: ["faculty"], makes: true, form: { operation: "create", title: "Solar lamp", summary: "A cheap lamp" }, keep: newest("startup_idea", "idea") },
  { action: "actions/ventures.ts#ideaAction", name: "edit an idea", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "invite", idea: id.idea, email: demoEmail("outsider") }) },
  { action: "actions/ventures.ts#incubationAction", name: "apply", as: "student", others: ["student2"], first: async ({ q, id }) => { await q("UPDATE startup_idea SET share_incubation=true,resources_used=false,funding_used=false,project_linked=false WHERE id=$1", [id.idea]); await q("UPDATE startup_idea_member SET contribution='Design' WHERE idea_id=$1", [id.idea]); }, form: ({ id }) => ({ operation: "submit", idea: id.idea, pitch: "Lamps for all" }) },
  { action: "actions/ventures.ts#disclosureAction", name: "disclose", as: "student", also: ["faculty"], makes: true, form: { operation: "create", title: "Lamp clip", description: "A new clip" } },
  { action: "actions/innovation.ts#innovationAction", name: "join a pilot", as: "student", makes: true, form: { operation: "join", experiment: "outcome-graph" } },
  // People, joining and records
  { action: "actions/onboarding.ts#previewImportAction", name: "teacher list", as: "admin", makes: true, form: { csv: "name,email,phone,department,teaches,mentor_of\nTina Fictional,tina@nexus.example.invalid,,Mechanical Engineering,,\n", source_system: "Paper list", authorized_by: "The principal" }, keep: newest("roster_import", "teachers") },
  { action: "actions/onboarding.ts#applyImportAction", name: "add teachers", as: "admin", form: ({ id }) => ({ import: id.teachers }) },
  { action: "actions/onboarding.ts#previewStudentImportAction", name: "student list", as: "admin", makes: true, form: { mode: "pending", csv: "name,email,usn,semester,section,phone\nUma Fictional,uma@nexus.example.invalid,4XX26EC090,1,Section A,\n", source_system: "Paper list", authorized_by: "The principal" }, keep: newest("roster_import", "students") },
  { action: "actions/onboarding.ts#applyStudentImportAction", name: "add students", as: "admin", form: ({ id }) => ({ import: id.students }) },
  { action: "actions/reconcile.ts#reconcileAction", name: "compare lists", as: "admin", makes: true, form: { csv: "name,email,usn\nUma Fictional,uma@nexus.example.invalid,4XX26EC090\n", source_system: "Paper list", authorized_by: "The principal" } },
  { action: "actions/onboarding.ts#requestJoinAction", name: "ask to join", as: "nobody", role: "student", personal: true, form: { institution: f.institution, name: "Nila No College", usn: "4XX26EC091", semester: "1", section: f.section, phone: "" }, keep: newest("signup_request", "signup") },
  { action: "actions/onboarding.ts#decideJoinAction", name: "approve a student", as: "faculty", also: ["hod", "admin", "principal"], others: ["faculty2"], form: ({ id }) => ({ request: [id.signup], decision: "approved" }), keep: async () => undefined },
  { action: "actions/onboarding.ts#undoApprovalAction", name: "undo an approval", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ request: id.signup }), keep: async () => undefined },
  { action: "actions/onboarding.ts#requestStaffJoinAction", name: "ask to join as staff", as: "nobody", role: "faculty", personal: true, form: { institution: f.institution, role: "faculty", name: "Nila No College", department: f.department }, keep: newest("staff_join_request", "staff") },
  { action: "actions/onboarding.ts#decideStaffJoinAction", name: "approve staff", as: "admin", form: ({ id }) => ({ request: [id.staff], decision: "approved" }) },
  { action: "actions/onboarding.ts#acceptNoticeAction", name: "accept the notice", as: "student", also: ["faculty", "hod", "principal", "admin", "transport", "driver"], makes: true, form: async () => ({ version: (await import("../../lib/consent")).NOTICE.version }) },
  { action: "actions/calendar-feed.ts#calendarFeedAction", name: "private calendar address", as: "student", also: ["faculty"], makes: true, form: { operation: "create" } },
  { action: "actions/onboarding.ts#consentRequiredAction", name: "ask everyone to accept", as: "admin", makes: true, form: { required: "true" } },
  { action: "actions/onboarding.ts#correctRecordAction", name: "correct a USN", as: "admin", form: ({ who }) => ({ account: who.student.id, field: "usn", value: "4XX26EC001", reason: "Typed wrong" }) },
  { action: "actions/onboarding.ts#nameCorrectionAction", name: "name", as: "admin", form: ({ who }) => ({ operation: "name-request", account: who.student.id, name: "Asha S Sen", reason: "Certificate" }), keep: newest("name_correction", "name") },
  { action: "actions/onboarding.ts#nameCorrectionAction", name: "decide a name", as: "principal", also: [], others: ["admin"], form: ({ id }) => ({ operation: "name-decide", correction: id.name, decision: "approve", reason: "Seen" }) },
  { action: "actions/credential-checks.ts#credentialCheckAction", name: "record", as: "admin", makes: true, form: { code: "ABCDEF012345", holder: "Asha Sen", issuer: "Northfield Institute · Fictional demo", kind: "bonafide", outcome: "needs_follow_up", note: "Asked again" } },
  { action: "actions/semester.ts#semesterMoveAction", name: "new semester", as: "admin", also: ["hod"], others: ["hod2"], makes: true, form: async ({ send }) => {
    const fields = { last: day(20), first: day(30), term: "Term 2", section: f.section, [`from:${f.section}`]: f.term, [`semester:${f.section}`]: "1", [`subjects:${f.section}`]: "Refusal Physics" };
    return { ...fields, seen: String((await send("actions/semester.ts#semesterMoveAction", "admin", "admin", fields) as { plan?: { seen: string } }).plan?.seen) };
  }, keep: newest("semester_move", "move") },
  { action: "actions/semester.ts#semesterRecordAction", name: "undo a move", as: "admin", also: ["hod"], others: ["hod2"], form: ({ id }) => ({ operation: "undo", move: id.move }) },
  // Care
  { action: "actions/courses.ts#courseAction", name: "give a mentor", as: "admin", form: ({ who }) => ({ operation: "mentor-assign", student: who.student.id, mentor: who.faculty.id }), keep: newest("mentor_assignment", "mentoring") },
  { action: "actions/student-care.ts#studentCareAction", name: "mentor diary", as: "faculty", others: ["faculty2"], form: ({ id }) => ({ operation: "diary-meeting", assignment: id.mentoring, met_on: day(-1), topic: "Marks", agreed_action: "Study daily", parent_contact: "none" }) },
  { action: "actions/student-care.ts#studentCareAction", name: "report ragging", as: "student", also: ["faculty", "hod", "admin", "principal", "transport", "driver"], makes: true, form: { operation: "ragging-report", what_happened: "Shouting", where_when: "Canteen", anonymous: "yes" }, keep: newest("ragging_report", "ragging") },
  { action: "actions/student-care.ts#studentCareAction", name: "name the reporter", as: "principal", form: ({ id }) => ({ operation: "ragging-reveal", report: id.ragging, reason: "Needed for the inquiry" }) },
  { action: "actions/student-life.ts#studentLifeAction", name: "office directory", as: "admin", makes: true, form: { operation: "office-publish", name: "Fees desk", location: "Block A", hours: "9 to 4", requirements: "ID card", channel: "counter", contact: "Counter 2" } },
  { action: "actions/student-life.ts#studentLifeAction", name: "representative", as: "admin", form: ({ who }) => ({ operation: "representative-record", student: who.student.id, position: "Class representative", basis: "elected", reason: "Class vote" }) },
  { action: "actions/mentor-discovery.ts#mentorDiscoveryAction", name: "offer", as: "faculty", makes: true, form: { operation: "offer", expertise: "Circuits", revision: "0" } },
  // Parents
  { action: "actions/guardian.ts#guardianWorkspace", name: "approve parent access", as: "admin", makes: true, form: { operation: "approve-policy", "approved-by": "Leela Varma", "approved-on": day(-1), version: "1", reference: "File 1" }, keep: async () => undefined },
  { action: "actions/guardian.ts#guardianWorkspace", name: "invite a parent", as: "student", form: { operation: "invite", email: "nobody.refusals@nexus.example.invalid", relationship: "parent" }, makes: true, keep: newest("guardian_link", "link") },
  { action: "actions/guardian.ts#guardianSelf", name: "parent accepts", as: "nobody", role: "student", personal: true, others: ["rival", "student2"], form: ({ id }) => ({ operation: "accept", link: id.link, name: "Nila No College" }), keep: async ({ q, id, who }) => {
    await q("UPDATE guardian_link SET identity_outcome='verified',identity_checked_by=$2,identity_checked_at=now(),evidence_type='other' WHERE id=$1", [id.link, who.admin.id]);
    await q("UPDATE membership SET ended_at=now() WHERE account_id=$1", [who.nobody.id]);
  } },
  { action: "actions/guardian.ts#guardianWorkspace", name: "share with a parent", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "grant", link: id.link, types: ["attendance", "transport"], purpose: "Follow my attendance", days: "90" }), keep: async () => undefined },
  { action: "actions/push.ts#subscribeGuardianPush", name: "parent alerts on", as: "nobody", role: "student", personal: true, others: ["student2", "rival"], quiet: true, form: {}, call: (run, { }) => run(linkOf(), "https://fcm.googleapis.com/fcm/send/refusal-parent"), first: async ({ id }) => { parentLink = id.link; }, keep: async () => undefined },
  { action: "actions/push.ts#unsubscribeGuardianPush", name: "parent alerts off", as: "nobody", role: "student", personal: true, others: ["student2", "rival"], quiet: true, form: {}, call: run => run(linkOf()) },
  // The person's own device and guide
  { action: "actions/push.ts#subscribePush", name: "alerts on", as: "student", also: ["faculty", "hod", "principal", "admin", "transport", "driver"], makes: true, form: {}, call: (run, { institution, role }) => run({ institution, role }, "https://fcm.googleapis.com/fcm/send/refusal"), keep: async () => undefined },
  { action: "actions/push.ts#unsubscribePush", name: "alerts off", as: "student", also: ["faculty", "hod", "principal", "admin", "transport", "driver"], makes: true, form: {}, call: (run, { institution, role }) => run({ institution, role }) },
  { action: "actions/guide.ts#walkthroughAction", name: "tour", as: "student3", also: ["faculty", "hod", "principal", "admin", "transport", "driver"], makes: true, form: {}, call: (run, { institution, role }) => run(institution, role, "finished") },
  { action: "actions/guide.ts#hideFirstStepsAction", name: "first steps", as: "student", also: ["faculty", "hod", "principal", "admin", "transport", "driver"], makes: true, form: {} },
  { action: "actions/workspace.ts#chooseWorkspace", name: "switch workspace", as: "student", also: ["faculty", "hod", "principal", "admin", "transport", "driver"], makes: true, reads: true, form: {}, call: (run, { institution, role }) => { const form = new FormData(); form.set("workspace", new URLSearchParams({ institution, role }).toString()); return run(form); } },
  { action: "actions/search.ts#searchAction", name: "related words", as: "admin", makes: true, form: { operation: "related-add", words: "fees, dues" } },
  { action: "actions/student-admission.ts#studentAdmission", name: "preview approval", as: "admin", makes: true, first: async () => { process.env.NEXUS_ONBOARDING_PREVIEW = "true"; }, form: { operation: "approve", email: "vani@nexus.example.invalid", section: f.section, term: f.term } },
  { action: "fees/review-actions.ts#feeReviewAction", name: "sample review", as: "admin", also: ["hod"], makes: true, first: async () => { process.env.NEXUS_FEES_PREVIEW = "true"; }, form: { operation: "submit" } },
  // Buses
  { action: "actions/transport.ts#transportAction", name: "route", as: "transport", makes: true, form: { operation: "create-route", code: "RF1", title: "Refusal east", direction: "inbound" }, keep: newest("transport_route", "route") },
  { action: "actions/route-setup.ts#routeDraftAction", name: "stops", as: "transport", form: ({ id }) => ({ operation: "save-route-draft", route: id.route, after: "0", stops: JSON.stringify([{ label: "Depot", lat: 12.25, lon: 76.62, offset: 0 }, { label: "Square", lat: 12.255, lon: 76.61, offset: 8 }]) }) },
  { action: "actions/route-setup.ts#importRoutesAction", name: "route sheet", as: "transport", form: async ({ send }) => ({ intent: "confirm", sheet: routeSheet, token: tokenOf(await send("actions/route-setup.ts#importRoutesAction", "transport", "transport", { intent: "preview", sheet: routeSheet })) }) },
  { action: "actions/transport-safety.ts#transportSafetyAction", name: "emergency guidance", as: "transport", makes: true, form: { operation: "propose-guidance", procedure: "Stop the bus and call the desk.", channel: "in_app" }, keep: newest("transport_emergency_guidance", "guidance") },
  { action: "actions/transport-safety.ts#transportSafetyAction", name: "approve guidance", as: "principal", form: ({ id }) => ({ operation: "approve-guidance", guidance: id.guidance }) },
  { action: "actions/bus-list.ts#importBusListAction", name: "bus sheet", as: "transport", form: async ({ send }) => ({ intent: "confirm", sheet: busSheet, token: tokenOf(await send("actions/bus-list.ts#importBusListAction", "transport", "transport", { intent: "preview", sheet: busSheet })) }) },
  { action: "actions/bus-list.ts#busListAction", name: "bus details", as: "transport", also: ["admin"], first: async ({ q, id, who }) => {
    [{ id: id.bus }] = await q<{ id: string }>("INSERT INTO transport_bus (institution_id,code,area,route_id) VALUES ($1,'RF1','East',$2) RETURNING id", [f.institution, id.route]);
    [{ id: id.stop }] = await q<{ id: string }>("INSERT INTO transport_bus_stop (institution_id,bus_id,stop_order,label,pickup_time) VALUES ($1,$2,1,'East Gate','07:45') RETURNING id", [f.institution, id.bus]);
    void who;
  }, form: ({ id }) => ({ operation: "set-bus-details", bus: id.bus, plate: "KA09AB1234", route: "", seats: "" }) },
  { action: "actions/bus-list.ts#busListAction", name: "my bus", as: "student", also: ["faculty"], form: ({ id }) => ({ operation: "change-my-bus", choice: `${id.bus}:${id.stop}` }), keep: async () => undefined },
  { action: "actions/bus-list.ts#busTripsAction", name: "trips from the list", as: "transport", first: async ({ q }) => {
    const [bus] = await q<{ id: string }>("INSERT INTO transport_bus (institution_id,code,area) VALUES ($1,'RF8','South') RETURNING id", [f.institution]);
    await q("INSERT INTO transport_bus_stop (institution_id,bus_id,stop_order,label,pickup_time) VALUES ($1,$2,1,'South Gate','07:45'),($1,$2,2,'South Circle','07:45'),($1,$2,3,'South Lake','08:05')", [f.institution, bus.id]);
  }, form: async ({ send }) => {
    return { intent: "confirm", seats: "40", days: ["1"], token: tokenOf(await send("actions/bus-list.ts#busTripsAction", "transport", "transport", { intent: "preview", seats: "40", days: ["1"] })) };
  }, keep: async ({ q, id, who }) => {
    const [stop] = await q<{ bus_id: string; id: string; route_id: string; route_stop_id: string }>("SELECT s.* FROM transport_bus_stop s JOIN transport_bus b ON (b.institution_id,b.id)=(s.institution_id,s.bus_id) WHERE b.institution_id=$1 AND b.code='RF8' ORDER BY s.stop_order LIMIT 1", [f.institution]);
    id.busRoute = stop.route_id; id.routeStop = stop.route_stop_id;
    await q("UPDATE transport_bus_rider SET bus_id=$2,stop_id=$3 WHERE account_id=$1", [who.student.id, stop.bus_id, stop.id]);
  } },
  { action: "actions/bus-list.ts#returnTripsAction", name: "evening trips", as: "transport", also: ["admin"], makes: true, form: { operation: "return-trips", departure: "16:30", lead: "10", days: ["1"] } },
  { action: "actions/bus-list.ts#saveStopPlaceAction", name: "stop place", as: "student", others: ["student2"], form: {}, call: (run, { institution, role }) => run(institution, role, { lat: 12.25, lon: 76.62, accuracy: 10 }) },
  { action: "actions/bus-list.ts#stopPinAction", name: "pin", as: "transport", also: ["admin"], form: ({ id }) => ({ operation: "place", route: id.busRoute, stop: id.routeStop }), call: (run, { institution, role, fields }) => run(institution, role, { ...fields, lat: 12.25, lon: 76.62 }) },
  { action: "actions/bus-list.ts#joinLookAlikesAction", name: "join stops", as: "transport", also: ["admin"], makes: true, reads: true, form: { operation: "join-look-alikes" } },
  { action: "actions/transport.ts#importFleetAction", name: "fleet", as: "transport", form: async ({ send }) => ({ intent: "confirm", csv: fleet, token: tokenOf(await send("actions/transport.ts#importFleetAction", "transport", "transport", { intent: "preview", csv: fleet })) }) },
  // Exam seating
  { action: "actions/exam-seating.ts#seatingAction", name: "easy seat", as: "admin", form: ({ who }) => ({ operation: "easy", student: who.student.id, needed: "yes" }) },
  // Timetable file
  { action: "timetable/upload/actions.ts#readTimetableFile", name: "read a file", as: "faculty", also: ["hod", "admin", "principal"], others: ["faculty2"], makes: true, reads: true, form: { section: f.section, file: week() } },
  { action: "timetable/upload/actions.ts#saveTimetableUpload", name: "save a week", as: "admin", also: ["hod", "principal", "faculty"], others: ["faculty2", "hod2"], makes: true, form: async ({ send, who }) => {
    const { draft } = await send("timetable/upload/actions.ts#readTimetableFile", "faculty", "faculty", { section: f.section, file: week() }) as { draft?: { cells: { entries: { teacher: string }[] }[] } };
    for (const cell of draft?.cells ?? []) for (const entry of cell.entries) entry.teacher = who.faculty.id;
    return { section: f.section, draft: JSON.stringify(draft ?? null) };
  } },
  // The person's own sign-in: no form can name someone else, so signed out is the case; the changes themselves are in tests/account-security.test.ts
  { action: "actions/account-security.ts#changePasswordAction", name: "change", as: "student", personal: true, reads: true, form: { current: "not the present one", new: "seven quiet yellow boats", again: "seven quiet yellow boats" } },
  { action: "actions/account-security.ts#sendPasswordCode", name: "code for a first password", as: "student3", personal: true, form: {} },
  { action: "actions/account-security.ts#setPasswordAction", name: "first password", as: "student3", personal: true, others: ["student"], form: { new: "seven quiet yellow boats", again: "seven quiet yellow boats" } },
  { action: "actions/account-security.ts#startSecondStep", name: "start", as: "hod2", personal: true, others: ["student", "faculty", "transport"], form: {}, keep: async () => undefined },
  { action: "actions/account-security.ts#confirmSecondStep", name: "confirm", as: "hod2", personal: true, reads: true, others: ["student"], form: { code: "000000" } },
  { action: "actions/account-security.ts#stopSecondStep", name: "stop", as: "hod2", personal: true, reads: true, others: ["student"], form: { code: "000000" } },
  { action: "actions/account-security.ts#officeSecondStepOff", name: "office switches it off", as: "admin", first: ({ q, who }) => q('UPDATE "user" SET "twoFactorEnabled"=true WHERE id=$1', [who.hod2.id]),
    form: ({ who }) => ({ account: who.hod2.id, checked: "on" }) },
  // Privacy
  { action: "actions/your-data.ts#yourDataAction", name: "who to contact", as: "admin", makes: true, form: { operation: "contact", name: "College office", reach: "Room 2" } },
  { action: "actions/your-data.ts#yourDataAction", name: "take a choice back", as: "student", makes: true, others: ["student2"], first: ({ q, who }) =>
    // The other student has said no already, so there is nothing of their own that the same press could take back.
    q("INSERT INTO account_preference (institution_id,account_id,discoverable) VALUES ($1,$2,true),($1,$3,false) ON CONFLICT (institution_id,account_id) DO UPDATE SET discoverable=EXCLUDED.discoverable", [f.institution, who.student.id, who.student2.id]), form: { operation: "take-back", choice: "discoverable" } },
  { action: "actions/your-data.ts#yourDataAction", name: "ask for deletion", as: "student", also: ["faculty", "hod", "admin", "principal", "transport", "driver"], makes: true, form: { operation: "delete-ask", what: "part", details: "My old goals" }, keep: newest("deletion_request", "deletion") },
  { action: "actions/your-data.ts#yourDataAction", name: "take the request back", as: "student", others: ["student2"], form: ({ id }) => ({ operation: "delete-withdraw", request: id.deletion }) },
  { action: "actions/your-data.ts#yourDataAction", name: "answer a request", as: "admin", form: ({ id }) => ({ operation: "delete-answer", request: id.deletion, decision: "agreed", answer: "We will delete them this week." }) },
  { action: "actions/your-data.ts#yourDataAction", name: "check a deletion first", as: "admin", first: async ({ q, id, who }) => {
    id.erasure = randomUUID();
    await q("INSERT INTO deletion_request (institution_id,id,account_id,what,details,state,answer,answered_by,closed_at) VALUES ($1,$2,$3,'everything','All of it','agreed','Agreed',$4,now())", [f.institution, id.erasure, who.student3.id, who.admin.id]);
  }, form: ({ id }) => ({ operation: "erase-prepare", request: id.erasure, name: "sam third  student" }), keep: async () => undefined },
  { action: "actions/your-data.ts#yourDataAction", name: "carry a deletion out", as: "admin2", also: ["principal"], others: ["admin"], form: ({ id }) => ({ operation: "erase-now", request: id.erasure, name: "Sam Third Student" }) },
  { action: "actions/your-data.ts#yourDataAction", name: "stop a deletion", as: "admin", also: ["principal"], form: ({ id }) => ({ operation: "erase-stop", request: id.erasure }) },
];
