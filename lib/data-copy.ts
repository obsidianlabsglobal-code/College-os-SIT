import { transaction } from "./db";
import { audit } from "./assignments";
import { device } from "./my-sessions";
import type { Scope } from "./scope";

// One file with the person's own records at one college. Each part names its columns, so nothing is copied by accident: no other
// person's name, no unpublished mark or answer, no note about the person that they cannot open themselves, no secret and no phone
// address used for alerts. What exists beyond this file is said in the file itself.
type Part = { title: string; roles?: Scope["role"][]; sql: string };
// $1 the college, $2 the person. `day` and `at` write times the way the college's clock does.
const at = (value: string) => `to_char(${value} AT TIME ZONE i.timezone,'YYYY-MM-DD HH24:MI')`;
const student: Scope["role"][] = ["student"], teaches: Scope["role"][] = ["faculty", "hod"];

export const parts: Part[] = [
  { title: "Your account", sql: `SELECT u.name AS "Name",u.email AS "Email",${at('u."createdAt"')} AS "Account made",
      (SELECT n.name FROM record_name n WHERE n.institution_id=$1 AND n.account_id=$2) AS "Name on college records",p.usn AS "USN",p.semester AS "Semester",p.phone AS "Phone"
    FROM "user" u JOIN institution i ON i.id=$1 LEFT JOIN person_detail p ON p.institution_id=$1 AND p.account_id=u.id WHERE u.id=$2` },
  { title: "Your roles here", sql: `SELECT m.role AS "Role",d.name AS "Department",${at("m.ended_at")} AS "Ended" FROM membership m JOIN institution i ON i.id=m.institution_id
    LEFT JOIN department d ON (d.institution_id,d.id)=(m.institution_id,m.department_id) WHERE m.institution_id=$1 AND m.account_id=$2 ORDER BY m.role` },
  { title: "Privacy notices you accepted", sql: `SELECT c.notice_version AS "Notice",${at("c.accepted_at")} AS "Accepted" FROM consent_record c JOIN institution i ON i.id=c.institution_id WHERE c.institution_id=$1 AND c.account_id=$2 ORDER BY 2` },
  { title: "Your requests to delete data", sql: `SELECT ${at("r.asked_at")} AS "Asked",r.what AS "What",r.details AS "Details",r.state AS "State",r.answer AS "Answer" FROM deletion_request r JOIN institution i ON i.id=r.institution_id WHERE r.institution_id=$1 AND r.account_id=$2 ORDER BY r.asked_at` },
  { title: "Your choices", sql: `SELECT p.large_text AS "Larger text",p.reduced_motion AS "Less motion",p.discoverable AS "Classmates can find you",p.locale AS "Date format",
      (SELECT count(*) FROM push_subscription x WHERE x.institution_id=$1 AND x.account_id=$2) AS "Phones with alerts" FROM account_preference p WHERE p.institution_id=$1 AND p.account_id=$2` },
  { title: "Your subjects", sql: `SELECT c.name AS "Subject",s.name AS "Class",r.role AS "As",${at("r.ended_at")} AS "Ended" FROM roster r JOIN institution i ON i.id=r.institution_id
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id) WHERE r.institution_id=$1 AND r.account_id=$2 ORDER BY 1,2` },
  { title: "Attendance", roles: student, sql: `SELECT ${at("a.held_at")} AS "Class held",c.name AS "Subject",a.status AS "Marked" FROM attendance_latest_mark a JOIN institution i ON i.id=a.institution_id
    JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE a.institution_id=$1 AND a.student_id=$2 ORDER BY a.held_at` },
  { title: "Attendance exceptions you asked for", roles: student, sql: `SELECT e.starts_on::text AS "From",e.ends_on::text AS "To",e.kind AS "Kind",e.reason AS "Reason",e.state AS "State",e.decision_reason AS "Answer" FROM attendance_exception e WHERE e.institution_id=$1 AND e.student_id=$2 ORDER BY 1` },
  { title: "Assignments you handed in", roles: student, sql: `SELECT a.title AS "Assignment",${at("s.submitted_at")} AS "Handed in",s.body AS "Your text",g.marks AS "Marks",a.max_marks AS "Out of",g.feedback AS "Feedback"
    FROM submission s JOIN institution i ON i.id=s.institution_id JOIN assignment a ON (a.institution_id,a.id)=(s.institution_id,s.assignment_id)
    LEFT JOIN LATERAL (SELECT x.marks,x.feedback FROM grade x WHERE (x.institution_id,x.submission_id)=(s.institution_id,s.id) AND x.published_at IS NOT NULL ORDER BY x.revision DESC LIMIT 1) g ON true
    WHERE s.institution_id=$1 AND s.student_id=$2 ORDER BY s.submitted_at` },
  { title: "Internal marks that are published", roles: student, sql: `SELECT c.name AS "Subject",a.name AS "Test",m.marks AS "Marks",a.max_marks AS "Out of",m.absent AS "Absent" FROM internal_assessment a
    JOIN LATERAL (SELECT x.marks,x.absent FROM internal_mark x WHERE (x.institution_id,x.assessment_id)=(a.institution_id,a.id) AND x.student_id=$2 ORDER BY x.revision DESC LIMIT 1) m ON true
    JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE a.institution_id=$1 AND a.published_at IS NOT NULL ORDER BY 1,2` },
  { title: "University results you entered", roles: student, sql: `SELECT e.semester AS "Semester",e.course_code AS "Code",e.course_name AS "Subject",t.attempt AS "Try",t.internal_marks AS "Internal",t.external_marks AS "External",t.review_by::text AS "Last date to apply for a revaluation"
    FROM student_result_entry e JOIN LATERAL (SELECT 1 AS attempt,e.internal_marks,e.external_marks,e.review_by UNION ALL SELECT a.attempt,a.internal_marks,a.external_marks,a.review_by FROM student_result_attempt a
      WHERE a.institution_id=$1 AND a.student_id=$2 AND a.entry_id=e.id) t ON true WHERE e.institution_id=$1 AND e.student_id=$2 ORDER BY 1,2,4` },
  { title: "Activities, internships and projects", roles: student, sql: `SELECT kind AS "Kind",title AS "Title",organisation AS "Where",started_on::text AS "From",ended_on::text AS "To",hours AS "Hours",points_claimed AS "Points claimed",points_awarded AS "Points given",state AS "State",proof_filename AS "Proof file" FROM student_record_entry WHERE institution_id=$1 AND student_id=$2 ORDER BY started_on` },
  { title: "Requests to the office", roles: student, sql: `SELECT ${at("r.created_at")} AS "Sent",r.category AS "About",r.description AS "Your words",CASE WHEN r.withdrawn_at IS NULL THEN r.status ELSE 'taken back' END AS "State",r.outcome AS "Answer" FROM service_request r JOIN institution i ON i.id=r.institution_id WHERE r.institution_id=$1 AND r.student_id=$2 ORDER BY r.created_at` },
  { title: "Cases you opened", sql: `SELECT ${at("c.created_at")} AS "Opened",c.kind AS "Kind",c.title AS "Title",c.body AS "Your words",CASE WHEN c.withdrawn_at IS NULL THEN c.state ELSE 'taken back' END AS "State",c.outcome AS "Outcome" FROM case_record c JOIN institution i ON i.id=c.institution_id WHERE c.institution_id=$1 AND c.opened_by=$2 ORDER BY c.created_at` },
  { title: "Certificates", roles: student, sql: `SELECT c.kind AS "Kind",c.state AS "State",${at("c.issued_at")} AS "Issued",c.verification_code AS "Code" FROM certificate c JOIN institution i ON i.id=c.institution_id WHERE c.institution_id=$1 AND c.student_id=$2 AND c.state<>'draft' ORDER BY c.issued_at` },
  { title: "Fees", roles: student, sql: `SELECT code AS "Code",label AS "Fee",(amount_paise/100.0)::numeric(14,2)::text AS "Rupees",due_on::text AS "Due" FROM fee_record WHERE institution_id=$1 AND student_id=$2 AND state='approved' ORDER BY due_on` },
  { title: "Library and equipment loans", sql: `SELECT coalesce(b.title,r.name) AS "Item",${at("l.issued_at")} AS "Taken",l.due_on::text AS "Due",${at("l.returned_at")} AS "Returned" FROM custody_loan l JOIN institution i ON i.id=l.institution_id
    LEFT JOIN library_item b ON (b.institution_id,b.id)=(l.institution_id,l.book_id) LEFT JOIN campus_resource r ON (r.institution_id,r.id)=(l.institution_id,l.resource_id) WHERE l.institution_id=$1 AND l.borrower_id=$2 ORDER BY l.issued_at` },
  { title: "Room bookings you asked for", sql: `SELECT r.name AS "Room",b.purpose AS "For",${at("lower(b.slot)")} AS "From",${at("upper(b.slot)")} AS "To",b.state AS "State" FROM facility_booking b JOIN institution i ON i.id=b.institution_id JOIN campus_resource r ON (r.institution_id,r.id)=(b.institution_id,b.resource_id) WHERE b.institution_id=$1 AND b.requester_id=$2 ORDER BY lower(b.slot)` },
  { title: "Your bus", sql: `SELECT b.code AS "Bus",s.label AS "Stop",r.name AS "Name on the list",r.year AS "Year" FROM transport_bus_rider r JOIN transport_bus b ON (b.institution_id,b.id)=(r.institution_id,r.bus_id) LEFT JOIN transport_bus_stop s ON (s.institution_id,s.id)=(r.institution_id,r.stop_id) WHERE r.institution_id=$1 AND r.account_id=$2 AND r.active ORDER BY 1` },
  { title: "Leave you asked for", roles: ["faculty", "hod", "principal", "admin"], sql: `SELECT kind AS "Kind",starts_on::text AS "From",ends_on::text AS "To",reason AS "Reason",CASE WHEN withdrawn_at IS NULL THEN state ELSE 'taken back' END AS "State" FROM staff_leave WHERE institution_id=$1 AND account_id=$2 ORDER BY starts_on` },
  { title: "Training and development", roles: teaches, sql: `SELECT title AS "Title",completed_on::text AS "Finished",hours AS "Hours",state AS "State",decision_reason AS "Answer" FROM development_record WHERE institution_id=$1 AND faculty_id=$2 ORDER BY completed_on` },
  { title: "Your teacher profile", roles: teaches, sql: `SELECT p.designation AS "Designation",d.name AS "Department",p.specialisation AS "Specialisation",p.highest_qualification AS "Highest qualification",p.further_qualifications AS "Further qualifications",p.joined_on::text AS "Joined",p.orcid AS "ORCID iD" FROM faculty_profile p LEFT JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id) WHERE p.institution_id=$1 AND p.account_id=$2` },
  { title: "Papers, courses and other work you added", roles: teaches, sql: `SELECT kind AS "Kind",title AS "Title",place AS "Where",year AS "Year",month AS "Month",link AS "Link" FROM faculty_work_item WHERE institution_id=$1 AND account_id=$2 ORDER BY year,month,title` },
  { title: "Your yearly appraisals", roles: ["faculty"], sql: `SELECT y.year AS "Year from June",CASE y.state WHEN 'draft' THEN 'not sent' WHEN 'sent' THEN 'with the head of department' WHEN 'with_principal' THEN 'with the principal' ELSE 'accepted' END AS "Step",
      y.words->>'teaching' AS "Teaching",y.words->>'research' AS "Research",y.words->>'service' AS "Department and college work",
      (SELECT string_agg((k->>'label')||': '||coalesce(k->>'value','nothing recorded'),'; ') FROM jsonb_array_elements(y.kept->'facts') k) AS "Numbers kept",
      (SELECT string_agg(n.key||': '||(n.value->>'text'),'; ') FROM jsonb_each(y.notes) n) AS "Your notes",(SELECT string_agg((g->>'title')||': '||(g->>'number')||' by May '||((g->>'year')::int+1),'; ') FROM jsonb_array_elements(y.targets) g) AS "Your targets",
      y.comment AS "Comment you got" FROM teacher_year y WHERE y.institution_id=$1 AND y.teacher_id=$2 ORDER BY y.year` },
  { title: "Profile", roles: student, sql: `SELECT bio AS "About you",interests AS "Interests",visibility AS "Who can read it" FROM student_profile WHERE institution_id=$1 AND student_id=$2` },
  { title: "Job and internship applications", roles: student, sql: `SELECT l.title AS "Listing",a.state AS "State",a.statement AS "Your statement",${at("a.submitted_at")} AS "Sent" FROM opportunity_application a JOIN institution i ON i.id=a.institution_id JOIN opportunity_listing l ON (l.institution_id,l.id)=(a.institution_id,a.listing_id) WHERE a.institution_id=$1 AND a.student_id=$2 ORDER BY a.updated_at` },
  { title: "Resume draft", roles: student, sql: `SELECT body AS "Text" FROM resume_draft WHERE institution_id=$1 AND student_id=$2` },
  { title: "Goals", roles: student, sql: `SELECT g.title AS "Goal",g.target_on::text AS "By",${at("g.done_at")} AS "Done" FROM learning_goal g JOIN institution i ON i.id=g.institution_id WHERE g.institution_id=$1 AND g.student_id=$2 ORDER BY g.created_at` },
  { title: "Study plan", roles: student, sql: `SELECT day::text AS "Day",to_char(starts_at,'HH24:MI') AS "Start",minutes AS "Minutes",topic AS "Topic" FROM study_block WHERE institution_id=$1 AND student_id=$2 AND removed_at IS NULL ORDER BY day,starts_at` },
  { title: "Reflections", roles: student, sql: `SELECT ${at("r.created_at")} AS "Written",r.body AS "Your words",r.shared AS "Shared with your mentor" FROM learning_reflection r JOIN institution i ON i.id=r.institution_id WHERE r.institution_id=$1 AND r.student_id=$2 ORDER BY r.created_at` },
  { title: "Flashcards", roles: student, sql: `SELECT deck AS "Deck",front AS "Front",back AS "Back" FROM flashcard WHERE institution_id=$1 AND student_id=$2 ORDER BY deck,front` },
  { title: "Practice quizzes", roles: student, sql: `SELECT q.title AS "Quiz",a.score AS "Score",a.total AS "Out of",${at("a.created_at")} AS "Taken" FROM quiz_attempt a JOIN institution i ON i.id=a.institution_id JOIN practice_quiz q ON (q.institution_id,q.id)=(a.institution_id,a.quiz_id) WHERE a.institution_id=$1 AND a.student_id=$2 ORDER BY a.created_at` },
  { title: "Clubs", sql: `SELECT p.name AS "Club",m.state AS "Membership" FROM club_member m JOIN club_proposal p ON (p.institution_id,p.id)=(m.institution_id,m.club_id) WHERE m.institution_id=$1 AND m.account_id=$2 ORDER BY 1` },
  { title: "Club events you joined", sql: `SELECT e.title AS "Event",${at("r.registered_at")} AS "Joined",${at("r.checked_in_at")} AS "Checked in" FROM club_registration r JOIN institution i ON i.id=r.institution_id JOIN club_event e ON (e.institution_id,e.id)=(r.institution_id,r.event_id) WHERE r.institution_id=$1 AND r.account_id=$2 ORDER BY r.registered_at` },
  { title: "Volunteering", roles: student, sql: `SELECT a.title AS "Activity",c.served_on::text AS "Day",c.hours AS "Hours",c.summary AS "Your words",c.state AS "State" FROM service_contribution c JOIN service_activity a ON (a.institution_id,a.id)=(c.institution_id,c.activity_id) WHERE c.institution_id=$1 AND c.student_id=$2 ORDER BY c.served_on` },
  { title: "Questions you asked AURA", sql: `SELECT ${at("q.created_at")} AS "Asked",q.question AS "Question" FROM (SELECT institution_id,created_at,question FROM aura_ask_run WHERE institution_id=$1 AND actor_id=$2 UNION ALL SELECT institution_id,created_at,message FROM aura_request WHERE institution_id=$1 AND actor_id=$2) q JOIN institution i ON i.id=q.institution_id ORDER BY q.created_at` },
  { title: "What you searched for", sql: `SELECT ${at("s.searched_at")} AS "When",s.query AS "Search" FROM search_recent s JOIN institution i ON i.id=s.institution_id WHERE s.institution_id=$1 AND s.account_id=$2 ORDER BY s.searched_at` },
  { title: "Who opened your records", roles: student, sql: `SELECT ${at("a.opened_at")} AS "When",a.reader_role AS "Role",a.what AS "What" FROM record_access a JOIN institution i ON i.id=a.institution_id
    WHERE a.institution_id=$1 AND a.subject_id=$2 AND a.what<>'support' ORDER BY a.id DESC LIMIT 1000` },
  { title: "What you did here", sql: `SELECT ${at("e.occurred_at")} AS "When",e.action AS "Action" FROM audit_event e JOIN institution i ON i.id=e.institution_id WHERE e.institution_id=$1 AND e.actor_id=$2 ORDER BY e.id DESC LIMIT 5000` },
];

export type DataCopy = { college: string; made: string; parts: { title: string; rows: Record<string, unknown>[] }[] };
export const NOT_IN_THE_COPY = "This file holds your records at this college that you can open yourself. It leaves out files you uploaded (open them where you uploaded them), marks that are not published, other people's names, course feedback (it is kept without your name), and notes staff keep about their own work. To ask about those, use the contact on the Your data page.";

/** The signed-in person's own copy. Every part reads by their account at this college. */
export async function dataCopy(scope: Scope): Promise<DataCopy> {
  return transaction(async client => {
    const key = [scope.institution, scope.account];
    const { rows: [head] } = await client.query<{ college: string; made: string }>(`SELECT i.name AS college,to_char(clock_timestamp() AT TIME ZONE i.timezone,'YYYY-MM-DD HH24:MI') AS made
      FROM institution i WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`, [...key, scope.role]);
    if (!head) throw new Error("No workspace.");
    const result: DataCopy["parts"] = [];
    for (const part of parts) if (!part.roles || part.roles.includes(scope.role)) result.push({ title: part.title, rows: (await client.query(part.sql, key)).rows });
    const { rows: sessions } = await client.query<{ ua: string | null; started: string; used: string }>(`SELECT s."userAgent" AS ua,${at('s."createdAt"')} AS started,${at('s."updatedAt"')} AS used
      FROM session s JOIN institution i ON i.id=$1 WHERE s."userId"=$2 AND s."expiresAt">clock_timestamp() ORDER BY s."createdAt"`, key);
    result.push({ title: "Where you are signed in", rows: sessions.map(s => ({ Device: device(s.ua), "Signed in": s.started, "Last used": s.used })) });
    await audit(client, scope, scope.institution, "privacy.data_copied", undefined, scope.account);
    return { ...head, parts: result };
  });
}

const escape = (value: unknown) => value === null || value === undefined ? "" : (typeof value === "boolean" ? value ? "Yes" : "No" : value instanceof Date ? value.toISOString() : String(value))
  .replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The copy as one page that opens on any phone or computer, without a connection. */
export function copyPage(copy: DataCopy, name: string) {
  const sections = copy.parts.map(part => `<section><h2>${escape(part.title)}</h2>${!part.rows.length ? "<p>Nothing recorded.</p>"
    : `<div><table><thead><tr>${Object.keys(part.rows[0]).map(key => `<th scope="col">${escape(key)}</th>`).join("")}</tr></thead><tbody>${part.rows.map(row =>
      `<tr>${Object.values(row).map(value => `<td>${escape(value)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`}</section>`).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your data at ${escape(copy.college)}</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:24px 16px}h1{font-size:1.6rem}h2{font-size:1.1rem;margin-top:2rem}div{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{border:1px solid #8888;padding:6px 8px;text-align:left;vertical-align:top;white-space:pre-wrap}</style></head>
<body><main><h1>Your data at ${escape(copy.college)}</h1><p>For ${escape(name)}. Made on ${escape(copy.made)}. ${escape(NOT_IN_THE_COPY)}</p>
${sections}</main></body></html>`;
}
