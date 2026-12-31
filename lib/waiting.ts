import { cache } from "react";
import type { PoolClient } from "pg";
import { db } from "./db";
import { orMissing, reportPart } from "./part-failure";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { notSuspendedSql } from "./suspension-sql";

// Everything one person asks and another person decides, in one list: who may decide it, how it reads and where it opens. My work, the
// number on the menu, the lines on the home and the alert to the people who decide all come from this list, so a new kind of request that is
// written down here reaches them everywhere, and one that is not fails tests/waiting.test.ts. Nothing here grants anything: each page and
// each decision keeps its own check, and `decides` says the same rule as that check.

type Role = Scope["role"];
export type Waiting = {
  /** Also the alert's kind, as "decide_<key>". */
  key: string;
  /** The heading in My work, and the words when several wait: "3 leave requests". */
  source: string; many: string;
  /** The table, `t` below, and the states of it (column state or status) in which it waits. */
  table: string; states?: readonly string[]; when?: string;
  /** What the alert and the audit event name; `t.id` unless said otherwise. */
  id?: string; since: string;
  roles: readonly Role[];
  /** SQL on `t` and on `w`, one current membership (account_id, role, department_id) in one of `roles`. */
  decides?: string;
  title: string; detail: string;
  /** Where the item itself is on its page. `place` is one more id the address needs (the club of an event), as SQL on `t`. */
  href: (query: string, id: string, place: string | null) => string; place?: string;
  /** The alert's words, before the title; and the audit events that start it. Without events, `quiet` says why nobody is alerted here. */
  ask: string; on?: readonly string[]; quiet?: string;
  /** Many arrive at once: one unread alert a day says it for all of them, and My work shows one line. */
  bulk?: true;
};

// ---- Small rules the list below shares ----

const course = (id: string) => `(SELECT xc.department_id FROM course xc WHERE xc.institution_id=t.institution_id AND xc.id=${id})`;
const offering = (id: string) => `(SELECT xc.department_id FROM offering xo JOIN course xc ON (xc.institution_id,xc.id)=(xo.institution_id,xo.course_id) WHERE xo.institution_id=t.institution_id AND xo.id=${id})`;
const heads = (department: string) => `w.department_id=${department}`;
const teaches = (id: string) => `EXISTS (SELECT 1 FROM roster xr WHERE xr.institution_id=t.institution_id AND xr.offering_id=${id} AND xr.account_id=w.account_id AND xr.role='faculty' AND xr.ended_at IS NULL)`;
const notOwn = (column: string) => `t.${column} IS DISTINCT FROM w.account_id`;
/** Still in the college in that role: without it the decision itself is refused, and the request would wait for ever. */
const still = (role: Role, column: string) => `EXISTS (SELECT 1 FROM membership xs WHERE xs.institution_id=t.institution_id AND xs.account_id=t.${column} AND xs.role='${role}' AND xs.ended_at IS NULL)`;
/** A duty the office lent (lib/delegation.ts), live now. */
const lentDuty = (duty: string, lab?: string) => `EXISTS (SELECT 1 FROM delegation xd WHERE xd.institution_id=t.institution_id AND xd.delegate_id=w.account_id AND xd.duty='${duty}'
  AND w.role IN ('faculty','hod')${lab ? ` AND xd.lab_id=${lab}` : ""} AND xd.revoked_at IS NULL AND clock_timestamp()>=xd.starts_at AND clock_timestamp()<xd.expires_at)`;
/** A decision an approver lent (lib/approval-rules.ts), live now. */
const lent = (kind: string, department?: string) => `EXISTS (SELECT 1 FROM approval_rule xa WHERE xa.institution_id=t.institution_id AND xa.delegate_id=w.account_id AND xa.kind='${kind}'
  ${department ? `AND xa.department_id=${department}` : ""} AND xa.revoked_at IS NULL AND clock_timestamp()>=xa.starts_at AND clock_timestamp()<xa.expires_at
  AND EXISTS (SELECT 1 FROM membership xg WHERE xg.institution_id=xa.institution_id AND xg.account_id=xa.granted_by AND xg.role=xa.granted_as AND xg.ended_at IS NULL
    AND (xa.granted_as<>'hod' OR xg.department_id=xa.department_id)))`;
/** A current officer of an active club (lib/clubverse.ts clubAccess), or its lead. */
const officer = (club: string, kinds = "'lead','officer'") => `EXISTS (SELECT 1 FROM club xc JOIN club_proposal xp USING (institution_id,id)
  JOIN club_member xm ON (xm.institution_id,xm.club_id)=(xc.institution_id,xc.id) AND xm.account_id=w.account_id AND xm.state='active'
  JOIN club_grant xg ON (xg.institution_id,xg.club_id)=(xc.institution_id,xc.id) AND xg.account_id=w.account_id AND xg.kind IN (${kinds}) AND xg.ended_at IS NULL
    AND xg.valid_from<=clock_timestamp() AND (xg.valid_until IS NULL OR xg.valid_until>clock_timestamp())
  WHERE xc.institution_id=t.institution_id AND xc.id=${club} AND xc.state='active' AND (w.role='student' AND xp.audience<>'faculty' OR w.role='faculty' AND xp.audience<>'students'))`;
const mentors = (faculty: string, student: string) => `(EXISTS (SELECT 1 FROM mentor_assignment xm WHERE xm.institution_id=t.institution_id AND xm.mentor_id=${faculty} AND xm.student_id=${student} AND xm.ended_at IS NULL)
  OR EXISTS (SELECT 1 FROM mentor_contact_request xm WHERE xm.institution_id=t.institution_id AND xm.faculty_id=${faculty} AND xm.student_id=${student} AND xm.state='accepted'))`;

/** Somebody who looks after the room or kit of a club booking now (lib/resource-booking.ts); without an account, anybody at all. */
const custodian = (account?: string) => `EXISTS (SELECT 1 FROM resource_custodian xc WHERE xc.institution_id=t.institution_id AND xc.resource_id=t.resource_id${account ? ` AND xc.account_id=${account}` : ""}
  AND xc.revoked_at IS NULL AND xc.starts_at<=clock_timestamp() AND xc.ends_at>clock_timestamp())`;

/** The incubation cell sees an idea its people shared with it, and nobody decides on an idea of their own. */
const incubator = (idea: string) => `EXISTS (SELECT 1 FROM startup_idea xi WHERE xi.institution_id=t.institution_id AND xi.id=${idea} AND xi.share_incubation AND NOT EXISTS (SELECT 1 FROM startup_idea_member xm
  WHERE xm.institution_id=xi.institution_id AND xm.idea_id=xi.id AND xm.account_id=w.account_id AND xm.ended_at IS NULL AND xm.declined_at IS NULL))`;

const by = (account: string) => studentName("t.institution_id", account, `(SELECT xu.name FROM "user" xu WHERE xu.id=${account})`);
const of = (table: string, id: string, label = "title") => `(SELECT x.${label} FROM ${table} x WHERE x.institution_id=t.institution_id AND x.id=${id})`;
const subject = (id: string) => `(SELECT xc.name||' · '||xs.name FROM offering xo JOIN course xc ON (xc.institution_id,xc.id)=(xo.institution_id,xo.course_id)
  JOIN section xs ON (xs.institution_id,xs.id)=(xo.institution_id,xo.section_id) WHERE xo.institution_id=t.institution_id AND xo.id=${id})`;
const days = `to_char(t.starts_on,'YYYY-MM-DD')||CASE WHEN t.ends_on<>t.starts_on THEN ' to '||to_char(t.ends_on,'YYYY-MM-DD') ELSE '' END`;
const words = (text: string) => `'${text.replaceAll("'", "''")}'`;
const at = (path: string, anchor?: string) => (query: string, id: string) => `${path}?${query}${anchor ? `#${anchor.replace("%", id)}` : ""}`;

const office: readonly Role[] = ["admin"], principal: readonly Role[] = ["principal"], hod: readonly Role[] = ["hod"], teacher: readonly Role[] = ["faculty"],
  anyClub: readonly Role[] = ["student", "faculty"];

// ---- The list ----

export const waiting: readonly Waiting[] = [
  // Teaching and attendance
  { key: "class_change", source: "Class change", many: "class changes to decide", table: "class_change_request", states: ["pending"], since: "t.created_at", roles: office,
    title: `(SELECT ${subject("s.offering_id")} FROM class_session s WHERE s.institution_id=t.institution_id AND s.id=t.session_id)`, detail: `${by("t.requested_by")}||' asks for a new time or room'`,
    href: (q, id) => `/timetable?${q}&change=${id}#class-changes`, ask: "A teacher asks to move a class", on: ["class_change.requested"] },
  { key: "exam_duty", source: "Exam duty", many: "exam duty requests to decide", table: "exam_duty_request", states: ["pending"], since: "t.created_at", roles: ["admin", "hod", "faculty"],
    decides: `${notOwn("requested_by")} AND (w.role='admin' OR ${lentDuty("exam_cell")})`, title: of("exam_sitting", "t.sitting_id"), detail: `${by("t.requested_by")}||' asks to swap or move this duty'`,
    href: (q, id) => `/timetable?${q}&change=${id}#duty-changes`, ask: "A teacher asks to change an exam duty", on: ["exam_duty.requested"] },
  { key: "leave", source: "Leave", many: "leave requests to decide", table: "staff_leave", states: ["pending", "with_principal"], since: "t.created_at", roles: ["hod", "principal"],
    decides: `${notOwn("account_id")} AND (w.role='hod' AND t.state='pending' AND ${heads("t.department_id")} OR w.role='principal' AND t.state='with_principal')`,
    title: `${by("t.account_id")}||' · '||${days}`, detail: "CASE t.state WHEN 'pending' THEN 'Awaiting your decision' ELSE 'Sent on by the HOD for your decision' END",
    href: at("/leave", "item-%"), ask: "Leave to decide", on: ["leave.requested", "leave.with_principal"] },
  { key: "appraisal", source: "Appraisals", many: "appraisals to read", table: "teacher_year", states: ["sent", "with_principal"], since: "t.sent_at", roles: ["hod", "principal"],
    decides: `${notOwn("teacher_id")} AND EXISTS (SELECT 1 FROM teacher_year_setting xs WHERE xs.institution_id=t.institution_id AND xs.is_on) AND (w.role='principal' AND t.state='with_principal' OR w.role='hod' AND t.state='sent' AND EXISTS (
      SELECT 1 FROM roster xr JOIN membership xt USING (institution_id,account_id,role) WHERE xr.institution_id=t.institution_id AND xr.account_id=t.teacher_id AND xr.role='faculty' AND xr.ended_at IS NULL AND xt.ended_at IS NULL AND ${heads(offering("xr.offering_id"))}))`,
    title: by("t.teacher_id"), detail: "t.year||'-'||to_char((t.year+1)%100,'FM00')", href: (q, id) => `/appraisal?${q}&open=${id}`, ask: "Appraisal to read", on: ["appraisal.sent", "appraisal.sent_principal", "appraisal.approved"] },
  { key: "correction", source: "Attendance correction", many: "attendance corrections to decide", table: "attendance_correction", states: ["submitted"], since: "t.created_at", roles: teacher,
    decides: `EXISTS (SELECT 1 FROM class_session s WHERE s.institution_id=t.institution_id AND s.id=t.session_id AND ${teaches("s.offering_id")} AND (s.faculty_id=w.account_id OR NOT EXISTS (
      SELECT 1 FROM roster hr JOIN membership hm USING (institution_id,account_id,role) WHERE (hr.institution_id,hr.offering_id,hr.account_id)=(s.institution_id,s.offering_id,s.faculty_id) AND hr.role='faculty'
        AND hr.ended_at IS NULL AND hm.ended_at IS NULL)))`, title: `(SELECT ${subject("s.offering_id")} FROM class_session s WHERE s.institution_id=t.institution_id AND s.id=t.session_id)`,
    detail: by("t.student_id"), href: at("/timetable", "corrections"), ask: "Attendance correction", quiet: "The rule attendance-correction-route in lib/automation.ts tells the teacher." },
  { key: "absence", source: "Attendance exception", many: "attendance exceptions to decide", table: "attendance_exception", states: ["requested"], since: "t.created_at", roles: hod,
    decides: `${notOwn("student_id")} AND EXISTS (SELECT 1 FROM roster r JOIN membership sm USING (institution_id,account_id,role) WHERE r.institution_id=t.institution_id AND r.account_id=t.student_id AND r.role='student'
      AND r.ended_at IS NULL AND sm.ended_at IS NULL AND ${heads(offering("r.offering_id"))})`, title: `${by("t.student_id")}||' · '||${days}`, detail: words("A student asks for missed days to be excused"),
    href: at("/attendance-exceptions", "exception-%"), ask: "A student asks for missed days to be excused", on: ["attendance_exception.requested"] },
  { key: "condonation", source: "Attendance condonation", many: "condonation requests to decide", table: "attendance_condonation", states: ["requested", "recommended"], since: "t.created_at", roles: ["hod", "principal"],
    decides: `${notOwn("student_id")} AND (w.role='hod' AND t.state='requested' AND ${heads(offering("t.offering_id"))} OR w.role='principal' AND t.state='recommended')`,
    title: `${by("t.student_id")}||' · '||(SELECT xc.name FROM offering xo JOIN course xc ON (xc.institution_id,xc.id)=(xo.institution_id,xo.course_id) WHERE xo.institution_id=t.institution_id AND xo.id=t.offering_id)`,
    detail: "CASE t.state WHEN 'requested' THEN 'Awaiting your recommendation' ELSE 'Recommended by the HOD' END", href: at("/eligibility", "item-%"), ask: "Condonation to decide",
    on: ["condonation.requested", "condonation.recommended"] },
  { key: "allocation", source: "Teaching allocation", many: "teaching proposals to decide", table: "allocation_proposal", states: ["proposed"], since: "t.created_at", roles: office,
    title: `${by("t.faculty_id")}||' → '||${subject("t.offering_id")}`, detail: `'Proposed by '||${by("t.proposed_by")}`, href: at("/overview", "item-%"), ask: "Teaching to decide", on: ["allocation.proposed"] },
  { key: "course_plan", source: "Course plan", many: "course plans to approve", table: "course_plan", states: ["submitted"], id: "t.offering_id", since: "NULL::timestamptz", roles: ["hod", "faculty"],
    decides: `(w.role='hod' AND ${heads(offering("t.offering_id"))} OR w.role='faculty' AND NOT ${teaches("t.offering_id")} AND ${lent("course_plan", offering("t.offering_id"))})`,
    title: subject("t.offering_id"), detail: words("Awaiting your approval"), href: (q, id) => `/overview?${q}#plan-${id}`, ask: "Course plan to approve", on: ["course_plan.submitted"] },
  { key: "course_outcome", source: "Course outcome", many: "course outcomes to approve", table: "course_outcome", states: ["proposed"], since: "NULL::timestamptz", roles: hod, decides: heads(course("t.course_id")),
    title: `t.code||' · '||${of("course", "t.course_id", "name")}`, detail: `'Proposed by '||${by("t.proposed_by")}`, href: at("/outcomes", "item-%"), ask: "Course outcome to approve", on: ["outcome.course_proposed"] },
  { key: "concept", source: "Course concept", many: "course concepts to approve", table: "course_concept", states: ["proposed"], since: "t.created_at", roles: hod,
    decides: heads(`(SELECT xc.department_id FROM course_outcome xo JOIN course xc ON (xc.institution_id,xc.id)=(xo.institution_id,xo.course_id) WHERE xo.institution_id=t.institution_id AND xo.id=t.course_outcome_id)`),
    title: "t.name", detail: `'Proposed by '||${by("t.created_by")}`, href: at("/outcomes", "item-%"), ask: "Course concept to approve", on: ["concept.added"] },
  { key: "internal_marks", source: "Internal marks plan", many: "internal marks plans to approve", table: "cie_plan", states: ["proposed"], since: "t.proposed_at", roles: hod, decides: heads(offering("t.offering_id")),
    title: subject("t.offering_id"), detail: `'Proposed by '||${by("t.proposed_by")}`, place: "t.offering_id", href: (q, _id, offering) => `/exams?${q}#item-${offering}`, ask: "Internal marks plan to approve", on: ["cie.proposed"] },
  { key: "timetable", source: "Timetable file", many: "timetable files to check", table: "timetable_upload", states: ["waiting"], since: "t.created_at", roles: ["admin", "hod"],
    decides: `(w.role='admin' OR EXISTS (SELECT 1 FROM offering xo JOIN course xc ON (xc.institution_id,xc.id)=(xo.institution_id,xo.course_id) WHERE xo.institution_id=t.institution_id AND xo.section_id=t.section_id AND xc.department_id=w.department_id))`,
    title: of("section", "t.section_id", "name"), detail: `'Sent by '||${by("t.uploaded_by")}`, href: at("/timetable/upload", "item-%"), ask: "Timetable file to check", on: ["timetable.upload_sent"] },
  { key: "milestone", source: "Team work", many: "pieces of team work to review", table: "milestone_evidence", when: "t.review='pending'", since: "t.submitted_at", roles: teacher, decides: teaches("t.offering_id"),
    title: `${of("team_milestone", "t.milestone_id")}||' · '||${of("project_team", "t.team_id", "name")}`, detail: `'Sent by '||${by("t.submitted_by")}`, href: at("/groups", "item-%"), ask: "Team work to review", on: ["team.evidence_submitted"] },

  // People and their records
  { key: "student_joining", source: "Student approvals", many: "students waiting to join", table: "signup_request", states: ["pending"], since: "t.created_at", roles: ["faculty", "hod", "admin"], bulk: true,
    decides: `(w.role='admin' OR w.role='hod' AND EXISTS (SELECT 1 FROM offering xo JOIN course xc ON (xc.institution_id,xc.id)=(xo.institution_id,xo.course_id) WHERE xo.institution_id=t.institution_id AND xo.section_id=t.section_id
        AND xc.department_id=w.department_id) OR w.role='faculty' AND (EXISTS (SELECT 1 FROM roster xr JOIN offering xo ON (xo.institution_id,xo.id)=(xr.institution_id,xr.offering_id)
        WHERE xr.institution_id=t.institution_id AND xr.account_id=w.account_id AND xr.role='faculty' AND xr.ended_at IS NULL AND xo.section_id=t.section_id)
        OR EXISTS (SELECT 1 FROM section_mentor xm WHERE xm.institution_id=t.institution_id AND xm.section_id=t.section_id AND xm.account_id=w.account_id AND xm.ended_at IS NULL)))`,
    title: "t.name", detail: words("Check each name and USN"), href: at("/approvals/students"), ask: "Students are waiting to join", on: ["signup.requested", "roster_import.student_requested"] },
  { key: "staff_joining", source: "Staff approvals", many: "staff members waiting to join", table: "staff_join_request", states: ["pending"], since: "t.created_at", roles: office,
    title: "t.name", detail: words("Asked to join the college"), href: at("/approvals/staff"), ask: "A staff member asks to join", on: ["staff_join.requested"] },
  { key: "name", source: "Name correction", many: "name corrections to decide", table: "name_correction", states: ["requested"], since: "t.requested_at", roles: ["admin", "principal"], decides: notOwn("requested_by"),
    title: "t.old_name||' → '||t.new_name", detail: words("Awaiting your decision"), href: (q, id) => q.includes("role=admin") ? `/admin/students?${q}#item-${id}` : `/approvals/delegated?${q}#item-${id}`,
    ask: "Name correction to decide", on: ["student_record.name_requested"] },
  { key: "student_record", source: "Student record", many: "student records to check", table: "student_record_entry", states: ["submitted"], since: "t.created_at", roles: ["faculty", "hod", "admin"], bulk: true,
    decides: `${notOwn("student_id")} AND (w.role='admin' OR w.role='hod' AND EXISTS (SELECT 1 FROM roster r WHERE r.institution_id=t.institution_id AND r.account_id=t.student_id AND r.role='student' AND r.ended_at IS NULL AND ${heads(offering("r.offering_id"))})
      OR w.role='faculty' AND EXISTS (SELECT 1 FROM roster r JOIN offering xo ON (xo.institution_id,xo.id)=(r.institution_id,r.offering_id) WHERE r.institution_id=t.institution_id AND r.account_id=t.student_id AND r.role='student'
        AND r.ended_at IS NULL AND (${teaches("r.offering_id")} OR EXISTS (SELECT 1 FROM section_mentor xm WHERE xm.institution_id=t.institution_id AND xm.section_id=xo.section_id AND xm.account_id=w.account_id AND xm.ended_at IS NULL))))`,
    title: `t.title||' · '||${by("t.student_id")}`, detail: words("Points and records students added"), href: at("/activity-points", "record-%"), ask: "Student records are waiting for your check", on: ["student_record.added"] },
  { key: "deletion", source: "Data deletion", many: "requests to delete data", table: "deletion_request", states: ["open"], since: "t.asked_at", roles: office, decides: notOwn("account_id"),
    title: by("t.account_id"), detail: words("Asks for their data to be deleted"), href: at("/admin/privacy", "item-%"), ask: "A person asks for their data to be deleted", on: ["privacy.deletion_asked"] },
  { key: "erasure", source: "Data to delete", many: "deletions need a second person", table: "erasure", when: "t.done_at IS NULL AND t.prepared_at>clock_timestamp()-interval '14 days'", id: "t.request_id", since: "t.prepared_at", roles: ["admin", "principal"],
    decides: `${notOwn("prepared_by")} AND EXISTS (SELECT 1 FROM deletion_request r WHERE r.institution_id=t.institution_id AND r.id=t.request_id AND r.state='agreed' AND r.account_id<>w.account_id)`,
    title: words("1 deletion needs a second person"), detail: words("Somebody checked it. Look at it and decide"), href: at("/admin/privacy", "erase-title"), ask: "A deletion needs a second person", on: ["privacy.erasure_prepared"] },
  { key: "mentorship", source: "Mentoring request", many: "mentoring requests to decide", table: "mentorship_request", states: ["pending"], when: still("student", "student_id"), since: "t.created_at", roles: ["admin", "faculty"], decides: "(w.role='admin' OR t.mentor_id=w.account_id)",
    title: by("t.student_id"), detail: words("A student asks for a mentor"), href: at("/mentoring", "item-%"), ask: "A student asks for a mentor", on: ["mentorship.requested"] },
  { key: "mentor_contact", source: "Mentoring contact", many: "students asking to talk to you", table: "mentor_contact_request", states: ["pending"], when: still("student", "student_id"), since: "t.created_at", roles: teacher, decides: "t.faculty_id=w.account_id",
    title: by("t.student_id"), detail: words("Asks to talk to you as a mentor"), href: at("/mentoring", "item-%"), ask: "A student asks to talk to you", on: ["mentor.contact_requested"] },
  { key: "mentor_listing", source: "Mentor profile", many: "mentor profiles to approve", table: "mentor_listing", states: ["pending"], when: still("faculty", "faculty_id"), id: "t.institution_id", since: "NULL::timestamptz", roles: office, bulk: true,
    title: by("t.faculty_id"), detail: words("Offers to mentor students"), href: at("/mentoring"), ask: "A teacher offers to mentor", on: ["mentor.offered"] },
  { key: "guardian_link", source: "Guardian check", many: "guardians to check", table: "guardian_link", when: "t.ended_at IS NULL AND t.guardian_id IS NOT NULL AND t.identity_outcome IS NULL", since: "t.guardian_accepted_at", roles: office, decides: `${notOwn("student_id")} AND ${notOwn("guardian_id")}`,
    title: by("t.student_id"), detail: words("A guardian accepted. Check who they are"), href: at("/guardians", "item-%"), ask: "A guardian to check", on: ["guardian.accepted"] },
  { key: "guardian_confirm", source: "Guardian link", many: "guardian links to confirm", table: "guardian_link", when: "t.ended_at IS NULL AND t.student_confirmed_at IS NULL", since: "t.created_at", roles: ["student"], decides: "t.student_id=w.account_id",
    title: "t.relationship", detail: words("The college recorded a guardian for you. Confirm it"), href: at("/guardians", "item-%"), ask: "Confirm your guardian", on: ["guardian.relationship_recorded"] },
  { key: "guardian_meeting", source: "Guardian meeting", many: "guardian meetings to answer", table: "guardian_meeting", states: ["requested"], when: "t.starts_at>clock_timestamp()", since: "t.created_at", roles: teacher, decides: "t.faculty_id=w.account_id",
    title: "t.topic", detail: words("A guardian asks to meet you"), href: at("/guardians", "item-%"), ask: "A guardian asks to meet you", on: ["guardian.meeting_requested"] },
  { key: "case", source: "Case", many: "cases to look at", table: "case_record", states: ["open", "in_progress"], when: "t.assigned_to IS NULL", since: "t.created_at", roles: ["admin", "hod", "transport"],
    decides: "false", title: words(""), detail: words(""), href: at("/cases"), ask: "", quiet: "My work reads cases with lib/cases.ts, which also says who may see each one; case-assigned-notify tells the owner and safety-escalate the office." },
  { key: "ragging", source: "Anti-ragging report", many: "anti-ragging reports open", table: "ragging_report", states: ["open", "in_review"], since: "NULL::timestamptz", roles: ["faculty", "hod", "admin", "principal"],
    decides: "EXISTS (SELECT 1 FROM ragging_committee_member xm WHERE xm.institution_id=t.institution_id AND xm.account_id=w.account_id AND xm.ended_at IS NULL)",
    title: words("Report for the committee"), detail: "CASE t.state WHEN 'open' THEN 'Nobody has looked at it yet' ELSE 'In review' END", href: at("/cases/anti-ragging", "item-%"), ask: "An anti-ragging report is waiting", on: ["ragging.reported"] },
  { key: "request", source: "Service request", many: "student requests to answer", table: "service_request", states: ["submitted", "in_progress"], since: "t.created_at", roles: office,
    decides: "false", title: words(""), detail: words(""), href: at("/requests"), ask: "", quiet: "My work reads requests with lib/connected.ts, which knows the desks; request-submitted-route and request-assigned-notify tell the people." },
  { key: "support", source: "Help for staff", many: "colleagues asking for help", table: "staff_support_request", when: "t.answered_at IS NULL", since: "t.created_at", roles: office, 
    title: "left(t.body,80)", detail: `'Asked by '||${by("t.requester_id")}`, href: at("/admin/adoption", "item-%"), ask: "A colleague asks for help", on: ["support.request"] },

  // College papers and money
  { key: "policy", source: "Policy", many: "policies to approve", table: "policy_version", states: ["draft"], id: "t.policy_id", since: "NULL::timestamptz", roles: ["principal", "hod", "faculty"],
    decides: `(w.role='principal' OR ${notOwn("drafted_by")} AND ${lent("policy")})`, title: `${of("policy", "t.policy_id")}||' · version '||t.version`, detail: words("Awaiting your approval"), href: at("/policies"), ask: "Policy to approve", on: ["policy.drafted"] },
  { key: "development", source: "Development record", many: "development records to check", table: "development_record", states: ["submitted"], since: "t.created_at", roles: hod, decides: `${notOwn("faculty_id")} AND ${heads("t.department_id")}`,
    title: "t.title", detail: `${by("t.faculty_id")}||' · '||t.hours::float8||' h'`, href: at("/growth", "item-%"), ask: "Development record to check", on: ["development.recorded"] },
  { key: "evidence", source: "Accreditation evidence", many: "pieces of evidence to approve", table: "accreditation_evidence", states: ["submitted"], since: "t.submitted_at", roles: principal, decides: notOwn("submitted_by"),
    title: "left(t.claim,80)", detail: `'Sent by '||${by("t.submitted_by")}`, href: at("/accreditation", "item-%"), ask: "Accreditation evidence to approve", on: ["accreditation.submitted"] },
  { key: "criterion", source: "Accreditation criterion", many: "criteria to approve", table: "accreditation_criterion", states: ["proposed"], since: "t.proposed_at", roles: principal, decides: notOwn("proposed_by"),
    title: "t.code||' · '||t.title", detail: `'Proposed by '||${by("t.proposed_by")}`, href: at("/accreditation", "item-%"), ask: "Accreditation criterion to approve", on: ["accreditation_criterion.proposed"] },
  { key: "agreement", source: "Agreement", many: "agreements to approve", table: "partnership_agreement", states: ["proposed"], since: "t.recorded_at", roles: principal, decides: notOwn("recorded_by"),
    title: "t.partner", detail: words("Awaiting your approval"), href: at("/partnerships", "item-%"), ask: "Agreement to approve", on: ["partnership.recorded"] },
  { key: "improvement", source: "Improvement plan", many: "improvement plans to approve", table: "improvement_plan", states: ["submitted"], since: "t.submitted_at", roles: principal,
    title: "t.title", detail: `'Sent by '||${by("t.submitted_by")}`, href: at("/improvement/plans", "item-%"), ask: "Improvement plan to approve", on: ["improvement_plan.submitted", "improvement_plan.revised"] },
  { key: "indicators", source: "Class indicators", many: "indicator sets to approve", table: "cohort_indicator_set", states: ["proposed"], since: "t.proposed_at", roles: principal,
    title: "'Version '||t.version", detail: `'Proposed by '||${by("t.proposed_by")}`, href: at("/indicators", "item-%"), ask: "Class indicators to approve", on: ["indicators.proposed"] },
  { key: "budget", source: "Budget", many: "budgets to approve", table: "budget", states: ["submitted"], since: "t.submitted_at", roles: principal,
    title: "t.title", detail: `'Sent by '||${by("t.submitted_by")}`, href: at("/budgets", "budget-%"), ask: "Budget to approve", on: ["budget.submitted", "budget.revised"] },
  { key: "purchase", source: "Purchase", many: "purchases to decide", table: "procurement_request", states: ["open", "submitted"], since: "coalesce(t.submitted_at,t.requested_at)", roles: ["admin", "principal", "hod", "faculty"],
    decides: `(t.state='open' AND w.role='admin' OR t.state='submitted' AND (w.role='principal' OR ${notOwn("requested_by")} AND ${notOwn("submitted_by")} AND ${lent("procurement")}))`, title: "t.item",
    detail: `CASE t.state WHEN 'open' THEN 'Asked by '||${by("t.requested_by")} ELSE 'Compared by the office. Awaiting your decision' END`, href: at("/procurement", "purchase-%"), ask: "Purchase to decide", on: ["procurement_request.created", "procurement_request.submitted"] },
  { key: "scholarship", source: "Scholarship", many: "scholarship applications to decide", table: "scholarship_application", states: ["submitted", "routed"], since: "coalesce(t.routed_at,t.submitted_at)", roles: ["admin", "principal", "hod", "faculty"],
    decides: `(t.state='submitted' AND w.role='admin' OR t.state='routed' AND (w.role='principal' OR ${notOwn("student_id")} AND ${notOwn("routed_by")} AND ${lent("scholarship")}))`,
    title: `${by("t.student_id")}`, detail: "CASE t.state WHEN 'submitted' THEN 'Check it and send it to the principal' ELSE 'Awaiting your decision' END", href: at("/scholarships", "item-%"), ask: "Scholarship application to decide",
    on: ["scholarship_application.submitted", "scholarship_application.routed"] },
  { key: "fee", source: "Fee", many: "fees to approve", table: "fee_record", states: ["proposed"], since: "t.recorded_at", roles: principal, decides: notOwn("recorded_by"), bulk: true,
    title: `t.label||' · '||${by("t.student_id")}`, detail: words("Recorded by the office"), href: at("/finance"), ask: "Fees are waiting for your approval", on: ["fee.recorded"] },
  { key: "invoice", source: "Invoice", many: "invoices to approve", table: "finance_invoice", states: ["awaiting_approval"], since: "t.recorded_at", roles: principal,
    title: "t.vendor||' · '||t.invoice_number", detail: words("Awaiting your approval"), href: at("/finance", "item-%"), ask: "Invoice to approve", on: ["invoice.recorded", "invoice.resent"] },
  { key: "credential", source: "Student certificate", many: "student certificates to check", table: "learning_credential", when: "t.decision IS NULL AND t.withdrawn_at IS NULL", since: "t.submitted_at", roles: office, bulk: true,
    title: `t.title||' · '||${by("t.student_id")}`, detail: words("A student added it. Check it"), href: at("/careers"), ask: "Student certificates are waiting for a check", on: ["career.credential-submit"] },

  // Research, new companies and partners
  { key: "research", source: "Research proposal", many: "research proposals to decide", table: "research_project", states: ["proposed"], since: "t.created_at", roles: hod, decides: heads("t.department_id"),
    title: "t.title", detail: `'Lead '||${by("t.lead_id")}`, href: at("/growth", "item-%"), ask: "Research proposal to decide", on: ["research.proposed"] },
  { key: "research_output", source: "Research work", many: "pieces of research work to review", table: "research_output", states: ["submitted"], since: "t.submitted_at", roles: teacher,
    decides: `EXISTS (SELECT 1 FROM research_milestone xm JOIN research_project xp ON (xp.institution_id,xp.id)=(xm.institution_id,xm.project_id) WHERE xm.institution_id=t.institution_id AND xm.id=t.milestone_id AND xp.state='approved' AND xp.lead_id=w.account_id)`,
    title: "left(t.summary,80)", detail: `'Sent by '||${by("t.submitted_by")}`, place: "(SELECT xm.project_id FROM research_milestone xm WHERE xm.institution_id=t.institution_id AND xm.id=t.milestone_id)", href: (q, id, project) => `/research/${project}?${q}#item-${id}`, ask: "Research work to review", on: ["research.output_submitted"] },
  { key: "contribution", source: "Research contribution", many: "research contributions to check", table: "research_contribution", states: ["submitted"], when: "t.withdrawn_at IS NULL", since: "t.consent_at", roles: teacher, decides: "t.reviewer_id=w.account_id",
    title: "t.title", detail: by("t.student_id"), place: "t.project_id", href: (q, id, project) => `/research/${project}?${q}#item-${id}`, ask: "Research contribution to check", on: ["research.contribution_submitted"] },
  { key: "research_invitation", source: "Research invitation", many: "research invitations to answer", table: "research_team_invitation", states: ["pending"], id: "t.project_id", since: "t.created_at", roles: ["student"], decides: "t.student_id=w.account_id",
    title: of("research_project", "t.project_id"), detail: `'From '||${by("t.invited_by")}`, href: at("/careers", "research-teams"), ask: "You are invited to a research project", on: ["research.team_invite"] },
  { key: "grant", source: "Research grant", many: "grant applications to decide", table: "grant_application", states: ["hod_review", "principal_review"], since: "t.created_at", roles: ["hod", "principal"],
    decides: `(w.role='hod' AND t.state='hod_review' AND ${heads("t.department_id")} OR w.role='principal' AND t.state='principal_review')`,
    title: "t.title", detail: by("t.applicant_id"), href: at("/growth", "item-%"), ask: "Grant application to decide", on: ["grant.submitted", "grant.hod_approved"] },
  { key: "sharing", source: "Sharing between departments", many: "sharing requests to decide", table: "collaboration_share", states: ["awaiting_approval"], since: "t.created_at", roles: hod, decides: heads("t.department_id"),
    title: `${by("t.owner_id")}||' → '||${by("t.collaborator_id")}`, detail: words("A teacher wants to share with another department"), href: at("/collaboration", "item-%"), ask: "Sharing to decide", on: ["collaboration.approval_requested"] },
  { key: "teacher_group", source: "Teacher group", many: "teacher group invitations to answer", table: "faculty_group_member", states: ["invited"], when: "(t.expires_at IS NULL OR t.expires_at>clock_timestamp())", id: "t.group_id", since: "t.invited_at", roles: teacher, decides: "t.account_id=w.account_id",
    title: of("faculty_group", "t.group_id", "name"), detail: `'From '||${by("t.invited_by")}`, href: at("/communities", "item-%"), ask: "You are invited to a teacher group", on: ["faculty_group.invited"] },
  { key: "invention", source: "Invention disclosure", many: "invention disclosures to decide", table: "ip_disclosure", states: ["filed", "under_review"], since: "t.filed_at", roles: principal,
    decides: "NOT EXISTS (SELECT 1 FROM ip_inventor xi WHERE xi.institution_id=t.institution_id AND xi.disclosure_id=t.id AND xi.account_id=w.account_id AND xi.ended_at IS NULL AND xi.declined_at IS NULL)",
    title: words("A new invention was filed"), detail: "CASE t.state WHEN 'filed' THEN 'Not opened yet' ELSE 'Under review' END", href: at("/ventures", "item-%"), ask: "Invention disclosure", on: ["ip.disclosure_filed"] },
  { key: "inventor", source: "Inventor invitation", many: "inventor invitations to answer", table: "ip_inventor", when: "t.accepted_at IS NULL AND t.declined_at IS NULL AND t.ended_at IS NULL", id: "t.disclosure_id", since: "t.invited_at", roles: anyClub, decides: "t.account_id=w.account_id",
    title: `'From '||${by("t.invited_by")}`, detail: words("Say whether you are one of the inventors"), href: at("/ventures", "item-%"), ask: "You are named as an inventor", on: ["ip.inventor_invited"] },
  { key: "founder", source: "Co-founder invitation", many: "co-founder invitations to answer", table: "startup_idea_member", when: "t.accepted_at IS NULL AND t.declined_at IS NULL AND t.ended_at IS NULL", id: "t.idea_id", since: "t.invited_at", roles: anyClub, decides: "t.account_id=w.account_id",
    title: `'From '||${by("t.invited_by")}`, detail: words("Join their idea, or decline"), href: at("/ventures", "item-%"), ask: "You are invited to an idea", on: ["idea.cofounder_invited"] },
  { key: "incubation", source: "Incubation", many: "incubation applications to decide", table: "incubation_application", states: ["submitted", "under_review"], since: "t.submitted_at", roles: ["admin", "principal"], decides: incubator("t.idea_id"),
    title: of("startup_idea", "t.idea_id"), detail: `'Sent by '||${by("t.submitted_by")}`, href: at("/ventures", "item-%"), ask: "Incubation application to decide", on: ["incubation.submitted"] },
  { key: "incubation_milestone", source: "Incubation milestone", many: "incubation milestones to check", table: "incubation_milestone", states: ["submitted"], since: "t.evidence_at", roles: ["admin", "principal"], decides: incubator("(SELECT xa.idea_id FROM incubation_application xa WHERE xa.institution_id=t.institution_id AND xa.id=t.application_id)"),
    title: "t.title", detail: `'Sent by '||${by("t.evidence_by")}`, href: at("/ventures", "item-%"), ask: "Incubation milestone to check", on: ["incubation.milestone_evidence"] },
  { key: "industry", source: "Company collaboration", many: "company collaborations to decide", table: "industry_collaboration", states: ["proposed"], since: "t.proposed_at", roles: principal,
    title: "t.title", detail: `'Proposed by '||${by("t.proposed_by")}`, href: at("/careers", "item-%"), ask: "Company collaboration to decide", on: ["collaboration.proposed"] },
  { key: "industry_invitation", source: "Company project", many: "company project invitations to answer", table: "collaboration_participant", states: ["invited"], id: "t.collaboration_id", since: "t.invited_at", roles: ["student"], decides: "t.student_id=w.account_id",
    title: of("industry_collaboration", "t.collaboration_id"), detail: words("Say yes or no to sharing your work"), href: at("/careers", "item-%"), ask: "You are invited to a company project", on: ["collaboration.invited"] },
  { key: "challenge", source: "Company brief", many: "answers to company briefs", table: "challenge_proposal", states: ["submitted"], since: "t.submitted_at", roles: office, bulk: true,
    title: "t.title", detail: by("t.lead_id"), href: at("/careers"), ask: "Student answers to a company brief are waiting", on: ["industry.proposal_submitted"] },
  { key: "alumni", source: "Alumni request", many: "alumni requests to decide", table: "alumni_request", states: ["requested"], id: "t.offer_id", since: "t.created_at", roles: office, bulk: true,
    title: `${of("alumni_offer", "t.offer_id")}||' · '||${by("t.student_id")}`, detail: words("A student asks for this offer"), href: at("/careers"), ask: "Students ask for alumni offers", on: ["alumni.requested"] },
  { key: "placement", source: "Placement application", many: "placement applications to answer", table: "opportunity_application", states: ["submitted"], id: "t.listing_id", since: "t.submitted_at", roles: office, bulk: true,
    decides: "EXISTS (SELECT 1 FROM opportunity_listing xl WHERE xl.institution_id=t.institution_id AND xl.id=t.listing_id AND xl.kind='placement')",
    title: `${of("opportunity_listing", "t.listing_id")}||' · '||${by("t.student_id")}`, detail: words("Students applied"), href: at("/careers"), ask: "Placement applications are waiting", on: ["application.submitted"] },
  { key: "resume", source: "Résumé to read", many: "résumés to read", table: "resume_review", when: "t.reviewed_at IS NULL AND t.withdrawn_at IS NULL", since: "t.requested_at", roles: teacher, decides: `t.reviewer_id=w.account_id AND ${mentors("t.reviewer_id", "t.student_id")}`,
    title: by("t.student_id"), detail: words("Asks what you think of it"), href: at("/careers", "item-%"), ask: "A student asks you to read a résumé", on: ["career.resume-review-request"] },

  // Rooms, labs and equipment
  { key: "room", source: "Room booking", many: "room bookings to decide", table: "facility_booking", states: ["requested"], when: "t.allocation_id IS NULL AND lower(t.slot)>clock_timestamp()", since: "t.created_at", roles: ["admin", "faculty", "hod"],
    decides: `(t.supervisor_id IS NOT NULL AND t.endorsed_by IS NULL AND w.role='faculty' AND t.supervisor_id=w.account_id
      OR (t.supervisor_id IS NULL OR t.endorsed_by IS NOT NULL) AND (w.role='admin' OR ${notOwn("requester_id")} AND ${lentDuty("lab", "t.resource_id")}))`,
    title: `${of("campus_resource", "t.resource_id", "name")}||' · '||${by("t.requester_id")}`, detail: "left(t.purpose,120)", href: at("/facilities", "item-%"), ask: "Room booking to decide", on: ["booking.requested", "booking.endorsed"] },
  { key: "lab_slot", source: "Lab time", many: "lab time requests to decide", table: "lab_allocation", when: "EXISTS (SELECT 1 FROM facility_booking xb WHERE xb.institution_id=t.institution_id AND xb.allocation_id=t.id AND xb.state='requested' AND lower(xb.slot)>clock_timestamp())", since: "t.created_at",
    roles: office, title: `${of("campus_resource", "t.resource_id", "name")}||' · '||${by("t.requested_by")}`,
    detail: "left(t.purpose,120)", href: at("/facilities/labs", "allocation-%"), ask: "Lab time to decide", on: ["lab_allocation.requested"] },
  { key: "equipment", source: "Equipment", many: "equipment requests to decide", table: "equipment_request", states: ["requested"], since: "t.created_at", roles: ["admin", "faculty"],
    decides: "(t.supervisor_id IS NOT NULL AND t.endorsed_by IS NULL AND w.role='faculty' AND t.supervisor_id=w.account_id OR (t.supervisor_id IS NULL OR t.endorsed_by IS NOT NULL) AND w.role='admin')",
    title: `${of("campus_resource", "t.resource_id", "name")}||' · '||${by("t.requester_id")}`, detail: "left(t.purpose,120)", href: at("/facilities", "item-%"), ask: "Equipment request to decide", on: ["equipment_request.requested", "equipment_request.endorsed"] },
  { key: "disposal", source: "Equipment disposal", many: "equipment disposals to decide", table: "equipment_lifecycle_change", states: ["proposed"], id: "t.resource_id", since: "t.requested_at", roles: principal, decides: notOwn("requested_by"),
    title: of("campus_resource", "t.resource_id", "name"), detail: "left(t.reason,120)", href: at("/facilities", "item-%"), ask: "Equipment disposal to decide", on: ["equipment.disposal_proposed"] },

  // Buses
  { key: "driver_leave", source: "Driver request", many: "driver requests to decide", table: "transport_driver_leave", states: ["pending"], since: "t.created_at", roles: ["transport"],
    title: `${by("t.driver_id")}||' · '||t.day`, detail: "CASE t.kind WHEN 'swap' THEN 'Swap with the backup driver' ELSE 'Leave' END", href: at("/transport", "item-%"), ask: "Driver request to decide", on: ["transport.driver_leave_requested"] },
  { key: "bus_safety", source: "Bus safety instructions", many: "bus safety instructions to approve", table: "transport_emergency_guidance", when: "t.approved_at IS NULL AND t.declined_at IS NULL AND t.retired_at IS NULL", since: "t.proposed_at", roles: principal, decides: notOwn("proposed_by"),
    title: words("New emergency instructions"), detail: `'Proposed by '||${by("t.proposed_by")}`, href: at("/transport/safety"), ask: "Bus safety instructions to approve", on: ["transport.emergency_proposed"] },

  // Clubs, sport and service
  { key: "club", source: "New club", many: "new clubs to decide", table: "club_proposal", states: ["submitted", "under_review"], since: "t.created_at", roles: office, decides: notOwn("founder_id"),
    title: "t.name", detail: `'Proposed by '||${by("t.founder_id")}`, href: at("/clubverse", "item-%"), ask: "New club to decide", on: ["club.proposal_submitted"] },
  { key: "club_founder", source: "Founding a club", many: "invitations to found a club", table: "club_founder_invite", when: "t.accepted_at IS NULL AND t.withdrawn_at IS NULL", id: "t.proposal_id", since: "t.created_at", roles: anyClub, decides: "t.account_id=w.account_id",
    title: of("club_proposal", "t.proposal_id", "name"), detail: words("You are named as a founding member. Accept or decline"), href: at("/clubverse", "item-%"), ask: "You are asked to found a club", on: ["club.founding_members_changed"] },
  { key: "club_joining", source: "Club members", many: "people asking to join a club", table: "club_member", states: ["requested"], id: "t.club_id", since: "t.updated_at", roles: anyClub, bulk: true, decides: `${notOwn("account_id")} AND ${officer("t.club_id")}`,
    title: `${of("club_proposal", "t.club_id", "name")}||' · '||${by("t.account_id")}`, detail: words("Asks to join"), href: (q, id) => `/clubverse/${id}?${q}`, ask: "People ask to join your club", on: ["club.membership_requested"] },
  { key: "club_invitation", source: "Club invitation", many: "club invitations to answer", table: "club_member", states: ["invited"], id: "t.club_id", since: "t.updated_at", roles: anyClub, decides: "t.account_id=w.account_id",
    title: of("club_proposal", "t.club_id", "name"), detail: words("You are invited to join"), href: (q, id) => `/clubverse/${id}?${q}`, ask: "You are invited to a club", on: ["club.membership_invited"] },
  { key: "club_event", source: "Club event", many: "club events to approve", table: "club_event", states: ["pending_approval"], since: "NULL::timestamptz", roles: office, decides: notOwn("author_id"),
    title: `t.title||' · '||${of("club_proposal", "t.club_id", "name")}`, detail: `'Sent by '||${by("t.author_id")}`, place: "t.club_id", href: (q, id, club) => `/clubverse/${club}?${q}#event-${id}`, ask: "Club event to approve", on: ["club.event_pending_approval"] },
  { key: "club_booking", source: "Club room or kit", many: "club bookings to decide", table: "resource_booking", states: ["requested"], since: "t.changed_at", roles: ["admin", "faculty", "student"],
    decides: `${notOwn("requested_by")} AND (${custodian("w.account_id")} OR w.role='admin' AND NOT ${custodian()})`,
    // Whoever looks after a room sees when it is asked for, never which event it is for or who asks (lib/resource-views.ts).
    title: of("campus_resource", "t.resource_id", "name"), detail: `CASE WHEN ${custodian()} THEN 'A club asks for it. Say yes or no' ELSE 'A club asks for it, and nobody looks after it. Choose a custodian' END`,
    href: at("/clubverse/booking", "item-%"), ask: "Club booking to decide", on: ["booking.requested"] },
  { key: "club_handover", source: "Club handover", many: "club handovers to approve", table: "club_handover", when: "t.approved_at IS NULL AND t.cancelled_at IS NULL", since: "NULL::timestamptz", roles: office, decides: `${notOwn("outgoing_id")} AND ${notOwn("incoming_id")}`,
    title: of("club_proposal", "t.club_id", "name"), detail: `${by("t.outgoing_id")}||' hands over to '||${by("t.incoming_id")}`, place: "t.club_id", href: (q, id, club) => `/clubverse/${club}?${q}#item-${id}`, ask: "Club handover to approve", on: ["club.handover_submitted"] },
  { key: "club_money", source: "Club money", many: "club money requests to decide", table: "club_finance_request", when: "t.decision IS NULL", since: "t.submitted_at", roles: office, decides: notOwn("submitted_by"),
    title: `t.title||' · '||${of("club_proposal", "t.club_id", "name")}`, detail: `'Asked by '||${by("t.submitted_by")}`, place: "t.club_id", href: (q, id, club) => `/clubverse/${club}?${q}#item-${id}`, ask: "Club money to decide", on: ["club.finance_submitted"] },
  { key: "club_election", source: "Club election", many: "club elections to approve", table: "club_election", when: "t.approved_at IS NULL AND t.closed_at IS NULL", since: "NULL::timestamptz", roles: office, decides: notOwn("proposed_by"),
    title: `t.title||' · '||${of("club_proposal", "t.club_id", "name")}`, detail: `'Proposed by '||${by("t.proposed_by")}`, place: "t.club_id", href: (q, id, club) => `/clubverse/${club}?${q}#item-${id}`, ask: "Club election to approve", on: ["club.election_proposed"] },
  { key: "club_record", source: "Club record", many: "club records to check", table: "club_archive_record", when: "t.decision IS NULL", since: "t.submitted_at", roles: office, decides: notOwn("submitted_by"),
    title: `t.title||' · '||${of("club_proposal", "t.club_id", "name")}`, detail: `'Sent by '||${by("t.submitted_by")}`, place: "t.club_id", href: (q, id, club) => `/clubverse/${club}?${q}#item-${id}`, ask: "Club record to check", on: ["club.archive_submitted"] },
  { key: "club_achievement", source: "Club achievement", many: "club achievements to check", table: "club_achievement", when: "t.decision IS NULL", since: "t.claimed_at", roles: ["admin", "student", "faculty"], bulk: true, decides: `${notOwn("account_id")} AND (w.role='admin' OR ${officer("t.club_id")})`,
    title: `t.title||' · '||${by("t.account_id")}`, detail: words("A member claims it. Check it"), place: "t.club_id", href: (q, id, club) => `/clubverse/${club}?${q}#item-${id}`, ask: "Club achievements are waiting for a check", on: ["club.achievement_claimed"] },
  { key: "club_partner", source: "Club project", many: "club project offers to answer", table: "club_project_collaboration", when: "t.decision IS NULL", id: "t.project_id", since: "NULL::timestamptz", roles: anyClub, decides: officer("t.partner_club_id", "'lead'"),
    title: of("club_project", "t.project_id"), detail: `'Offered by '||${by("t.offered_by")}`, place: "t.partner_club_id", href: (q, id, club) => `/clubverse/${club}?${q}#project-${id}`, ask: "Another club offers to work with yours", on: ["club.project_offer"] },
  { key: "club_paper", source: "Club paper", many: "club papers to review", table: "club_research_submission", when: "t.reviewed_at IS NULL", id: "t.project_id", since: "t.submitted_at", roles: teacher,
    decides: `${notOwn("submitted_by")} AND EXISTS (SELECT 1 FROM club_project pj WHERE pj.institution_id=t.institution_id AND pj.id=t.project_id AND pj.created_by=w.account_id AND pj.archived_at IS NULL AND ${officer("pj.club_id")})`,
    title: "t.title", detail: `'Sent by '||${by("t.submitted_by")}`, place: "(SELECT pj.club_id FROM club_project pj WHERE pj.institution_id=t.institution_id AND pj.id=t.project_id)", href: (q, id, club) => `/clubverse/${club}?${q}#project-${id}`, ask: "Club paper to review", on: ["club.research_manuscript_submitted"] },
  { key: "culture", source: "Stage role", many: "people asking for a stage role", table: "cultural_role_request", states: ["requested"], id: "t.role_id", since: "t.requested_at", roles: anyClub, bulk: true,
    decides: `${notOwn("student_id")} AND ${officer("(SELECT xp.club_id FROM cultural_role xr JOIN cultural_production xp ON (xp.institution_id,xp.id)=(xr.institution_id,xr.production_id) WHERE xr.institution_id=t.institution_id AND xr.id=t.role_id)")}`,
    title: `${of("cultural_role", "t.role_id", "name")}||' · '||${by("t.student_id")}`, detail: words("Asks for this role"), href: at("/clubverse/productions"), ask: "People ask for a stage role", on: ["culture.role_requested"] },
  { key: "service_hours", source: "Service hours", many: "service hours to check", table: "service_contribution", states: ["submitted"], since: "t.logged_at", roles: ["admin", "faculty", "student"], bulk: true,
    decides: `${notOwn("student_id")} AND EXISTS (SELECT 1 FROM service_activity xa WHERE xa.institution_id=t.institution_id AND xa.id=t.activity_id AND (w.role='admin' AND t.student_id=xa.coordinator_id
      OR xa.coordinator_id=w.account_id AND xa.coordinator_role=w.role AND (xa.published_by<>xa.coordinator_id OR ${officer("xa.club_id", "'lead','officer','advisor'")})))`,
    title: `${of("service_activity", "t.activity_id")}||' · '||${by("t.student_id")}`, detail: "t.hours::float8||' h'", href: at("/volunteering"), ask: "Service hours are waiting for a check", on: ["volunteering.hours_logged"] },
  { key: "trial", source: "Team trial", many: "students asking for a trial", table: "team_player", states: ["requested"], id: "t.team_id", since: "t.requested_at", roles: ["faculty", "hod"], bulk: true,
    decides: "EXISTS (SELECT 1 FROM sport_team xs WHERE xs.institution_id=t.institution_id AND xs.id=t.team_id AND xs.coach_id=w.account_id)",
    title: `${of("sport_team", "t.team_id", "name")}||' · '||${by("t.student_id")}`, detail: words("Asks to play for your team"), href: at("/sports", "item-%"), ask: "Students ask to play for your team", on: ["sport.trial_requested"] },
  { key: "sport_kit", source: "Sports kit", many: "sports kit requests to decide", table: "sport_kit_reservation", states: ["requested"], since: "NULL::timestamptz", roles: office,
    title: `${of("campus_resource", "t.resource_id", "name")}||' · '||${of("sport_team", "t.team_id", "name")}`, detail: `'Asked by '||${by("t.requester_id")}`, href: at("/sports", "kit-%"), ask: "Sports kit to decide", on: ["sport.kit_requested"] },
  { key: "team_trip", source: "Team trip", many: "team trips to decide", table: "sport_travel", states: ["requested"], since: "t.created_at", roles: office,
    title: `t.destination||' · '||${of("sport_team", "t.team_id", "name")}`, detail: `'Asked by '||${by("t.requested_by")}`, href: at("/sports", "item-%"), ask: "Team trip to decide", on: ["sport.travel_requested"] },
  { key: "team_bus", source: "Team bus", many: "team buses to decide", table: "sport_travel_request", states: ["requested"], since: "NULL::timestamptz", roles: office,
    title: `t.destination||' · '||${of("sport_team", "t.team_id", "name")}`, detail: `t.seats||' seats, asked by '||${by("t.requester_id")}`, href: at("/sports", "item-%"), ask: "Team bus to decide", on: ["sport.travel_requested"] },
];

// ---- Reading it ----

const column = (w: Waiting) => ["attendance_correction", "service_request"].includes(w.table) ? "t.status" : "t.state";
/** The open rows of one kind with the people who may decide them: FROM and WHERE, with $1 the college. */
const open = (w: Waiting) => `FROM ${w.table} t JOIN membership w ON w.institution_id=t.institution_id AND w.ended_at IS NULL AND w.role IN (${w.roles.map(r => `'${r}'`).join(",")})
  WHERE t.institution_id=$1${w.states ? ` AND ${column(w)} IN (${w.states.map(s => `'${s}'`).join(",")})` : ""}${w.when ? ` AND ${w.when}` : ""} AND (${w.decides ?? "true"})`;
const idOf = (w: Waiting) => w.id ?? "t.id";
export const waitingKind = (kind: string) => kind.startsWith("decide_") ? byKey.get(kind.slice(7)) : undefined;
const byKey = new Map(waiting.map(w => [w.key, w]));
/** The alert kinds a role can get. */
export const waitingKinds = (role: Role) => waiting.filter(w => w.on && w.roles.includes(role)).map(w => `decide_${w.key}`);

export type WaitingRow = { key: string; id: string; title: string; detail: string; since: Date | null; n: number; place: string | null };
const SHOWN = 50;
const mine = new Map<Role, string>();
// A bulk kind is one line; its number is the count. The person's own membership comes first, so a kind with nothing open costs one index look.
const listOf = (w: Waiting) => `(SELECT '${w.key}' AS key,${idOf(w)}::text AS id,(${w.title})::text AS title,(${w.detail})::text AS detail,${w.since} AS since,${w.bulk ? "count(*) OVER ()::int" : "1"} AS n,(${w.place ?? "NULL"})::text AS place
    ${open(w)} AND w.account_id=$2 AND w.role=$3 ORDER BY since,id LIMIT ${w.bulk ? 1 : SHOWN})`;
/** Everything in the list that this person may decide now, a page of each kind. One statement; read once for a page, however many parts ask. */
export const waitingFor = cache(async (institution: string, account: string, role: Role): Promise<WaitingRow[]> => {
  const kinds = waiting.filter(w => w.roles.includes(role) && w.decides !== "false");
  if (!kinds.length) return [];
  if (!mine.has(role)) mine.set(role, kinds.map(listOf).join("\nUNION ALL\n"));
  const { rows } = await db.query<WaitingRow>(mine.get(role)!, [institution, account, role]);
  // The head of two departments is one person.
  const seen = new Set<string>();
  return rows.filter(r => !seen.has(`${r.key} ${r.id} ${r.title}`) && seen.add(`${r.key} ${r.id} ${r.title}`));
});

/** The same list with each kind read by itself, for when the one statement failed: what can be read is shown, and the rest is named. */
export async function waitingApart(institution: string, account: string, role: Role, missing: string[]): Promise<WaitingRow[]> {
  const kinds = waiting.filter(w => w.roles.includes(role) && w.decides !== "false");
  return (await Promise.all(kinds.map(w => orMissing(`work.${w.key}`, db.query<WaitingRow>(listOf(w), [institution, account, role]).then(r => r.rows), [], missing, w.many)))).flat();
}

/** Of these alerts (newest first), the ones that still wait for this person: decided, taken back or somebody else's now is left out. */
export async function stillWaiting<T extends { kind: string; entity_id: string; place: string | null }>(scope: Scope, alerts: T[]): Promise<T[]> {
  const asked = Map.groupBy(alerts.filter(a => waitingKind(a.kind)), a => a.kind);
  if (!asked.size) return alerts;
  const values: unknown[] = [scope.institution, scope.account, scope.role];
  const sql = [...asked].map(([kind, items]) => {
    const w = waitingKind(kind)!;
    if (w.bulk) return `(SELECT '${kind}' AS kind,${idOf(w)}::text AS id,(${w.place ?? "NULL"})::text AS place ${open(w)} AND w.account_id=$2 AND w.role=$3 ORDER BY ${idOf(w)}=ANY($${values.push(items.map(i => i.entity_id))}::uuid[]) DESC,${w.since},${idOf(w)} LIMIT 1)`;
    values.push(items.map(i => i.entity_id));
    return `SELECT '${kind}' AS kind,${idOf(w)}::text AS id,(${w.place ?? "NULL"})::text AS place ${open(w)} AND w.account_id=$2 AND w.role=$3 AND ${idOf(w)}=ANY($${values.length}::uuid[])`;
  }).join(" UNION ALL ");
  // Not being able to tell is no reason to lose the alerts: then they all stay.
  const rows = await db.query<{ kind: string; id: string; place: string | null }>(sql, values).then(r => r.rows, error => { reportPart("alerts.waiting", error); return null; });
  if (!rows) return alerts;
  const live = new Map(rows.map(r => [waitingKind(r.kind)!.bulk ? r.kind : `${r.kind} ${r.id}`, r])), said = new Set<string>();
  return alerts.flatMap(a => {
    const w = waitingKind(a.kind), found = w && live.get(w.bulk ? a.kind : `${a.kind} ${a.entity_id}`);
    if (!w) return [a];
    // The newest alert of a bulk kind speaks for all of them, and opens one that still waits.
    if (!found || w.bulk && said.has(a.kind)) return [];
    said.add(a.kind);
    return [{ ...a, entity_id: found.id, place: found.place }];
  });
}

/** Nobody is told twice: of many at once, one unread alert a day; and of an invitation to one thing, not again when the next person is invited to it. */
const told = (w: Waiting, how: string) => `AND NOT EXISTS (SELECT 1 FROM notification xn WHERE xn.institution_id=t.institution_id AND xn.recipient_id=w.account_id AND xn.kind='decide_${w.key}' AND ${how})`;
const starts = Map.groupBy(waiting.flatMap(w => (w.on ?? []).map(event => ({ event, w }))), x => x.event);
/** Called with every audit event (lib/assignments.ts): when the event starts something in the list, the people who may decide it are told in
 * the app, in the same transaction, so a request that is stored has always reached somebody. Never the person who asked. Without `event`, the newest one of this action is meant (some
 * services and database functions write their own audit line). */
export async function tellDeciders(client: Pick<PoolClient, "query">, institution: string, actor: string, entity: string, action: string, event?: string) {
  for (const { w } of starts.get(action) ?? []) await client.query(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
    SELECT DISTINCT ON (w.account_id) t.institution_id,w.account_id,coalesce($4::bigint,(SELECT max(e.id) FROM audit_event e WHERE e.institution_id=$1 AND e.entity_id=$2::uuid AND e.action='${action}')),'decide_${w.key}',${idOf(w)},left(${words(w.ask)}${w.bulk ? "" : `||coalesce(': '||nullif(${w.title},''),'')`},300)
    ${open(w)} AND ${idOf(w)}=$2::uuid AND w.account_id<>$3 AND ${notSuspendedSql("w.institution_id", "w.account_id")}
      ${w.bulk ? told(w, "xn.read_at IS NULL AND xn.created_at>clock_timestamp()-interval '1 day'") : w.id ? told(w, `xn.entity_id=${w.id} AND xn.created_at>=${w.since}`) : ""}
    ORDER BY w.account_id ON CONFLICT DO NOTHING`, [institution, entity, actor, event ?? null]);
}
