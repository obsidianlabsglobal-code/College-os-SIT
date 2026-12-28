import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { listingEligible } from "./opportunities";
import { mentoringLink } from "./mentor-discovery";
import { attainedDepartments, attainedWords, courseDepartments, labReaderAllowed, linkCountsQuery, mentions, toLinkCounts, type LinkCounts } from "./outcomes";
import { interestWords, portfolio } from "./student-life";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// CR-010 / CR-015 / CR-016 / CR-031 / CR-032 / CR-033: application tracking on verified listings, office-recorded placement
// outcomes, and an outcome summary that counts only office-recorded placement offers.
const unavailable = stale;

/** A current student, and for a department listing a current course in that department. */
export const eligible = (listing: string, student: string) => `(EXISTS (SELECT 1 FROM membership em WHERE em.institution_id=${listing}.institution_id
    AND em.account_id=${student} AND em.role='student' AND em.ended_at IS NULL)
  AND (${listing}.department_id IS NULL OR EXISTS (SELECT 1 FROM roster er JOIN offering eo ON (eo.institution_id,eo.id)=(er.institution_id,er.offering_id)
    JOIN course ec ON (ec.institution_id,ec.id)=(eo.institution_id,eo.course_id)
    WHERE er.institution_id=${listing}.institution_id AND er.account_id=${student} AND er.role='student' AND er.ended_at IS NULL AND ec.department_id=${listing}.department_id)))`;
const open = `l.withdrawn_at IS NULL AND l.deadline >= (now() AT TIME ZONE i.timezone)::date`;

export type Application = { listing_id: string; title: string; kind: string; sponsor: string; deadline: string; state: string; statement: string;
  outcome_note: string | null; open: boolean; eligible: boolean; department: string | null;
  team_min:number|null; team_max:number|null; declared_team_size:number|null };
export async function myApplications(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<Application>(`SELECT a.listing_id,l.title,l.kind,l.sponsor,to_char(l.deadline,'YYYY-MM-DD') AS deadline,a.state,a.statement,a.outcome_note,l.team_min,l.team_max,a.declared_team_size,
      (${open}) AS open,${listingEligible("l", "$2")} AS eligible,d.name AS department
    FROM opportunity_application a JOIN opportunity_listing l ON (l.institution_id,l.id)=(a.institution_id,a.listing_id)
    JOIN institution i ON i.id=l.institution_id LEFT JOIN department d ON (d.institution_id,d.id)=(l.institution_id,l.department_id)
    WHERE a.institution_id=$1 AND a.student_id=$2 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY l.deadline`, [scope.institution, scope.account])).rows;
}

/** CR-010: whether the student meets a listing's structured requirement, and what to correct if not. */
export async function eligibility(scope: Scope, listing: string) {
  if (scope.role !== "student") return null;
  const { rows: [row] } = await db.query<{ eligible: boolean; department: string | null }>(`SELECT ${listingEligible("l", "$2")} AS eligible,d.name AS department
    FROM opportunity_listing l LEFT JOIN department d ON (d.institution_id,d.id)=(l.institution_id,l.department_id) WHERE l.institution_id=$1 AND l.id=$3`,
  [scope.institution, scope.account, listing]);
  if (!row) return null;
  return { eligible: row.eligible, explanation: explainEligibility(row.eligible, row.department) };
}
/** The plain explanation shown with a listing's eligibility (CR-010; reused by INV-006). */
export function explainEligibility(eligible: boolean, department: string | null) {
  return eligible ? (department ? `You currently take a ${department} course.` : "Open to all current students.")
    : `Requires a current ${department} course. If your enrolment is missing, ask the office to correct it.`;
}

export type RequirementCheck = { requirement: string; met: boolean; detail: string; fix: string | null; href: string | null };
/** CR-010: each requirement of a tracked application, whether it is met, and the concrete way to correct it. Only the
 * student who tracks the listing can read it, while they are a current student of the institution. */
export async function applicationRequirements(scope: Scope, listing: unknown): Promise<RequirementCheck[] | null> {
  const id = z.uuid().safeParse(listing);
  if (scope.role !== "student" || !id.success) return null;
  const { rows: [a] } = await db.query<{ open: boolean; eligible: boolean; department: string | null; source_url: string; deadline: string;
    team_min: number | null; team_max: number | null; declared_team_size: number | null; statement: string }>(`SELECT (${open}) AS open,
      ${listingEligible("l", "$2")} AS eligible,d.name AS department,l.source_url,to_char(l.deadline,'YYYY-MM-DD') AS deadline,
      l.team_min,l.team_max,a.declared_team_size,a.statement
    FROM opportunity_application a JOIN opportunity_listing l ON (l.institution_id,l.id)=(a.institution_id,a.listing_id)
    JOIN institution i ON i.id=l.institution_id LEFT JOIN department d ON (d.institution_id,d.id)=(l.institution_id,l.department_id)
    WHERE a.institution_id=$1 AND a.student_id=$2 AND a.listing_id=$3
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)`,
  [scope.institution, scope.account, id.data]);
  if (!a) return null;
  const materials = (await db.query<{ label: string; done: boolean }>(`SELECT r.label,(m.done_at IS NOT NULL) AS done FROM opportunity_required_material r
    LEFT JOIN application_material m ON (m.institution_id,m.listing_id,m.requirement_id)=(r.institution_id,r.listing_id,r.id) AND m.student_id=$2
    WHERE r.institution_id=$1 AND r.listing_id=$3 ORDER BY r.position`, [scope.institution, scope.account, id.data])).rows;
  const checks: RequirementCheck[] = [
    { requirement: "Open for applications", met: a.open, detail: a.open ? `Apply by ${a.deadline}.` : "The deadline has passed or the office withdrew the listing.",
      fix: a.open ? null : "This cannot be corrected here. Check the official source for a later round.", href: a.open ? null : a.source_url },
    { requirement: a.department ? `A current ${a.department} course` : "A current student", met: a.eligible,
      detail: explainEligibility(a.eligible, a.department),
      fix: a.eligible ? null : "Ask the office to correct your course enrolment. Support lists how to reach the office.", href: a.eligible ? null : "/support" },
  ];
  if (a.team_min !== null && a.team_max !== null) {
    const declared = a.declared_team_size;
    const ok = declared !== null && declared >= a.team_min && declared <= a.team_max;
    checks.push({ requirement: `A team of ${a.team_min}–${a.team_max} people`, met: ok,
      detail: declared === null ? "No team size declared yet." : `You declared ${declared}.`,
      fix: ok ? null : "Enter your team size in the draft and save it. The organizer still confirms eligibility.", href: null });
  }
  for (const m of materials) checks.push({ requirement: m.label, met: m.done, detail: m.done ? "Marked ready in your checklist." : "Required by the listing; not marked ready yet.",
    fix: m.done ? null : "Prepare it, then mark it ready in the materials checklist.", href: null });
  const written = a.statement.trim().length > 0;
  checks.push({ requirement: "A statement", met: written, detail: written ? "Draft saved." : "No statement saved yet.",
    fix: written ? null : "Write your statement in the draft and save it.", href: null });
  return checks;
}

const compareInput = z.array(z.uuid()).min(2).max(3).refine(ids => new Set(ids).size === ids.length);
export type ComparedListing = { id: string; kind: string; title: string; sponsor: string; eligibility: string; course_provider: string | null;
  funding_terms: string | null; team_min: number | null; team_max: number | null; deadline: string; source_url: string; verified_at: Date;
  department: string | null; eligible: boolean; explanation: string; required: string[] };
/** CR-003 / CR-009: two or three open listings side by side, with prerequisites or eligibility, what this student meets,
 * funding terms and the official source. Only listings the student can see in the directory are returned, in the order chosen. */
export async function compareListings(scope: Scope, raw: unknown): Promise<ComparedListing[] | null> {
  const ids = compareInput.safeParse(raw);
  if (scope.role !== "student" || !ids.success) return null;
  const { rows } = await db.query<Omit<ComparedListing, "explanation">>(`SELECT l.id,l.kind,l.title,l.sponsor,l.eligibility,l.course_provider,l.funding_terms,
      l.team_min,l.team_max,to_char(l.deadline,'YYYY-MM-DD') AS deadline,l.source_url,l.verified_at,d.name AS department,${listingEligible("l", "$2")} AS eligible,
      ARRAY(SELECT r.label FROM opportunity_required_material r WHERE r.institution_id=l.institution_id AND r.listing_id=l.id ORDER BY r.position) AS required
    FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id LEFT JOIN department d ON (d.institution_id,d.id)=(l.institution_id,l.department_id)
    WHERE l.institution_id=$1 AND l.id=ANY($3::uuid[]) AND ${open}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
      AND (l.kind<>'course' OR ${listingEligible("l", "$2")}) AND (d.id IS NULL OR d.active)`,
  [scope.institution, scope.account, ids.data]);
  return ids.data.flatMap(id => rows.filter(row => row.id === id)).map(row => ({ ...row, explanation: explainEligibility(row.eligible, row.department) }));
}

export function trackListing(scope: Scope, id: unknown) {
  const listing = z.uuid().parse(id);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    const { rows: [l] } = await client.query(`SELECT 1 FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id
      WHERE l.institution_id=$1 AND l.id=$2 AND ${open} AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$3 AND m.role='student' AND m.ended_at IS NULL)`,
    [scope.institution, listing, scope.account]);
    if (!l) throw new WorkflowError("This listing is closed or unavailable.");
    const added = await client.query("INSERT INTO opportunity_application (institution_id,listing_id,student_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [scope.institution, listing, scope.account]);
    if (!added.rowCount) throw new WorkflowError("You already track this listing.");
    // CR-015: the listing's published required materials start the private checklist.
    await client.query(`INSERT INTO application_material (institution_id,listing_id,student_id,label,requirement_id)
      SELECT institution_id,listing_id,$3,label,id FROM opportunity_required_material WHERE institution_id=$1 AND listing_id=$2 ORDER BY position`,
    [scope.institution, listing, scope.account]);
    await audit(client, scope, listing, "application.saved");
  });
}

const draftInput = z.object({ listing: z.uuid(), statement: z.string().trim().max(3000), submit: z.boolean(), teamSize:z.coerce.number().int().min(1).max(50).optional() });
/** CR-015 / CR-016: save the draft statement; submitting needs eligibility, an open listing and a statement. */
export function saveApplication(scope: Scope, raw: unknown) {
  const input = draftInput.parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE",
      [scope.institution,scope.account])).rowCount) throw unavailable();
    const { rows: [a] } = await client.query<{ state: string; open: boolean; eligible: boolean; team_min:number|null; team_max:number|null }>(`SELECT a.state,(${open}) AS open,${listingEligible("l", "$3")} AS eligible,l.team_min,l.team_max
      FROM opportunity_application a JOIN opportunity_listing l ON (l.institution_id,l.id)=(a.institution_id,a.listing_id) JOIN institution i ON i.id=l.institution_id
      WHERE a.institution_id=$1 AND a.listing_id=$2 AND a.student_id=$3 FOR UPDATE OF a`, [scope.institution, input.listing, scope.account]);
    if (!a || a.state !== "saved") throw new WorkflowError("Only a saved application can be edited.");
    if (input.submit) {
      if (!a.open) throw new WorkflowError("The deadline has passed or the listing was withdrawn.");
      if (!a.eligible) throw new WorkflowError("You do not meet this listing's requirement.");
      if (a.team_min !== null && a.team_max !== null &&
          (input.teamSize === undefined || input.teamSize < a.team_min || input.teamSize > a.team_max))
        throw new WorkflowError(`This hackathon needs a team of ${a.team_min}–${a.team_max} people. Check your declared team size.`);
      if (!input.statement) throw new WorkflowError("Write a statement before submitting.");
      const { rows: missing } = await client.query<{ label: string }>(`SELECT r.label FROM opportunity_required_material r
        WHERE r.institution_id=$1 AND r.listing_id=$2 AND NOT EXISTS (SELECT 1 FROM application_material m WHERE m.institution_id=$1
          AND m.listing_id=$2 AND m.student_id=$3 AND m.requirement_id=r.id AND m.done_at IS NOT NULL) ORDER BY r.position`,
      [scope.institution, input.listing, scope.account]);
      if (missing.length) throw new WorkflowError(`Mark each required material ready before submitting: ${missing.map(m => m.label).join(", ")}.`);
    }
    await client.query(`UPDATE opportunity_application SET statement=$4,state=$5,submitted_at=CASE WHEN $5='submitted' THEN clock_timestamp() END,updated_at=clock_timestamp(),declared_team_size=$6
      WHERE institution_id=$1 AND listing_id=$2 AND student_id=$3`, [scope.institution,input.listing,scope.account,input.statement,
      input.submit ? "submitted" : "saved",a.team_min===null ? null : input.teamSize??null]);
    await audit(client, scope, input.listing, input.submit ? "application.submitted" : "application.drafted");
  });
}

export function withdrawApplication(scope: Scope, id: unknown) {
  const listing = z.uuid().parse(id);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    const { rowCount } = await client.query(`UPDATE opportunity_application SET state='withdrawn',updated_at=clock_timestamp()
      WHERE institution_id=$1 AND listing_id=$2 AND student_id=$3 AND state IN ('saved','submitted','shortlisted')`, [scope.institution, listing, scope.account]);
    if (!rowCount) throw new WorkflowError("This application can no longer be withdrawn.");
    await audit(client, scope, listing, "application.withdrawn");
  });
}

export type Applicant = { listing_id: string; title: string; student_id: string; name: string; state: string; statement: string; outcome_note: string | null };
/** CR-032: the office sees submitted applicants for placement drives only. */
export async function placementApplicants(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<Applicant>(`SELECT a.listing_id,l.title,a.student_id,${studentName("$1", "u.id", "u.name")} AS name,a.state,a.statement,a.outcome_note
    FROM opportunity_application a JOIN opportunity_listing l ON (l.institution_id,l.id)=(a.institution_id,a.listing_id) AND l.kind='placement'
    JOIN "user" u ON u.id=a.student_id
    WHERE a.institution_id=$1 AND a.state IN ('submitted','shortlisted','offered','rejected')
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY l.deadline,l.title,name`, [scope.institution, scope.account])).rows;
}

const outcomeInput = z.object({ listing: z.uuid(), student: z.string().min(1).max(100), outcome: z.enum(["shortlisted", "offered", "rejected"]), note: z.string().trim().min(1).max(500) });
const next: Record<string, string[]> = { submitted: ["shortlisted", "rejected"], shortlisted: ["offered", "rejected"] };
export function recordOutcome(scope: Scope, raw: unknown) {
  const input = outcomeInput.parse(raw);
  return transaction(async client => {
    const { rowCount: admin } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (scope.role !== "admin" || !admin) throw unavailable();
    const { rows: [a] } = await client.query<{ state: string }>(`SELECT a.state FROM opportunity_application a
      JOIN opportunity_listing l ON (l.institution_id,l.id)=(a.institution_id,a.listing_id) AND l.kind='placement'
      WHERE a.institution_id=$1 AND a.listing_id=$2 AND a.student_id=$3 FOR UPDATE OF a`, [scope.institution, input.listing, input.student]);
    if (!a || !(next[a.state] ?? []).includes(input.outcome)) throw new WorkflowError("This applicant is unavailable or already decided.");
    await client.query(`UPDATE opportunity_application SET state=$4,outcome_note=$5,decided_by=$6,updated_at=clock_timestamp()
      WHERE institution_id=$1 AND listing_id=$2 AND student_id=$3`, [scope.institution, input.listing, input.student, input.outcome, input.note, scope.account]);
    await audit(client, scope, input.listing, `application.${input.outcome}`, undefined, input.student);
  });
}

/** CR-033: office-recorded placement offers per department (by the student's current courses), for the office and principal. */
export async function placementOutcomes(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  return (await db.query<{ department: string; students_offered: number; applicants: number }>(`SELECT d.name AS department,
      count(DISTINCT a.student_id) FILTER (WHERE a.state='offered')::int AS students_offered,count(DISTINCT a.student_id)::int AS applicants
    FROM opportunity_application a JOIN opportunity_listing l ON (l.institution_id,l.id)=(a.institution_id,a.listing_id) AND l.kind='placement'
    JOIN roster r ON r.institution_id=a.institution_id AND r.account_id=a.student_id AND r.role='student' AND r.ended_at IS NULL
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    WHERE a.institution_id=$1 AND a.state<>'saved' AND a.state<>'withdrawn'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    GROUP BY d.name ORDER BY d.name`, [scope.institution, scope.account, scope.role])).rows;
}

/** CR-013: a plain-text résumé draft from the profile and the student's own portfolio selection; nothing is sent. */
export async function resumeDraft(scope: Scope) {
  if (scope.role !== "student") return null;
  const { rows: [me] } = await db.query<{ name: string; interests: string | null }>(`SELECT ${studentName("$1", "u.id", "u.name")} AS name,p.interests FROM "user" u
    LEFT JOIN student_profile p ON p.institution_id=$1 AND p.student_id=u.id WHERE u.id=$2`, [scope.institution, scope.account]);
  const entries = (await portfolio(scope, scope.account)) ?? [];
  const lines = [me.name, "", "Interests", me.interests || "—", "", "Verified record"];
  lines.push(...(entries.length ? entries.map(e => `• ${e.title} — ${e.detail}`) : ["• Add verified records to your portfolio on My profile."]));
  return lines.join("\n");
}

// ---- INV-001 / INV-014: aggregate opportunity links for opted-in students (counts only) ----
const industryKinds = "('internship','job','placement','research','fellowship')";
/** Per opted-in student and listing (not withdrawn, deadline within the last year or still open): keyword (profile interests in
 * the listing text), graph (meets the listing's eligibility rule), chain (an eligible industry or research listing in the
 * department of research the student is linked to by mentoring or team membership), directory (every listing is shown to every
 * current student), relevant (shared outcome department or outcome word) and verified (an office-recorded offer). For an active
 * admin or principal, or the department's head. */
export async function opportunityLinks(scope: Scope, students: string[], department: string | null = null): Promise<LinkCounts | null> {
  if (!(await labReaderAllowed(scope, department))) return null;
  const text = "concat_ws(' ',l.title,l.sponsor,l.eligibility,l.kind)";
  const { rows: [row] } = await db.query(linkCountsQuery(`SELECT s.student,l.id,
      ${mentions(interestWords("s.student"), text)} AS keyword,
      ${eligible("l", "s.student")} AS graph,
      (l.kind IN ${industryKinds} AND ${eligible("l", "s.student")} AND l.department_id IN (SELECT cp.department_id FROM research_project cp
        WHERE cp.institution_id=$1 AND cp.state='approved' AND (${mentoringLink("cp.lead_id", "s.student")} OR EXISTS (SELECT 1 FROM research_team_member cm
          WHERE cm.institution_id=$1 AND cm.project_id=cp.id AND cm.student_id=s.student AND cm.ended_at IS NULL)))) AS chain,
      true AS directory,
      (l.department_id IN (${attainedDepartments("s.student")}) OR ${mentions(attainedWords("s.student"), text)}) AS relevant,
      EXISTS (SELECT 1 FROM opportunity_application va WHERE va.institution_id=$1 AND va.listing_id=l.id AND va.student_id=s.student AND va.state='offered') AS verified
    FROM students s CROSS JOIN opportunity_listing l JOIN institution i ON i.id=l.institution_id
    WHERE l.institution_id=$1 AND l.withdrawn_at IS NULL AND l.deadline >= (now() AT TIME ZONE i.timezone)::date - 365`),
  [scope.institution, scope.account, scope.role, department, students]);
  return toLinkCounts(row);
}

// ---- INV-006: opportunity equity, counts per department and year ----
export type ReachGroup = { department: string | null; year: number | null; students: number; pairs: number; eligible: number; explained: number;
  mismatched: number; noticed: number; applied: number; applied_ineligible: number; offered: number };
const reachInput = z.object({ listing: z.uuid().nullable(), department: z.uuid().nullable() });
/** Each current student is counted once, under the department of most of their current courses and the year from their
 * recorded semester. Per group: students, student–listing pairs, pairs eligible by the listing rule (the same rule the
 * application uses), pairs whose explanation agrees (independently recomputed from the listing's department), eligible pairs
 * reached by a published, unexpired notice naming the listing (in that notice's own audience), applications made and offers
 * recorded. Listings: the chosen one, or every open listing. For an active admin or principal, or the department's head. */
export async function opportunityReach(scope: Scope, raw: { listing?: string | null; department?: string | null }) {
  const input = reachInput.parse({ listing: raw.listing ?? null, department: raw.department ?? null });
  if (!(await labReaderAllowed(scope, input.department))) return null;
  return (await db.query<ReachGroup>(`WITH students AS (SELECT m.account_id AS student,
        (SELECT mc.department_id FROM roster mr JOIN offering mo ON (mo.institution_id,mo.id)=(mr.institution_id,mr.offering_id)
          JOIN course mc ON (mc.institution_id,mc.id)=(mo.institution_id,mo.course_id)
          WHERE mr.institution_id=$1 AND mr.account_id=m.account_id AND mr.role='student' AND mr.ended_at IS NULL
          GROUP BY mc.department_id ORDER BY count(*) DESC,mc.department_id LIMIT 1) AS department_id,
        (SELECT (pd.semester+1)/2 FROM person_detail pd WHERE pd.institution_id=$1 AND pd.account_id=m.account_id) AS year
      FROM (SELECT DISTINCT account_id FROM membership WHERE institution_id=$1 AND role='student' AND ended_at IS NULL) m
      WHERE EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)),
    scoped AS (SELECT * FROM students WHERE $4::uuid IS NULL OR department_id=$4::uuid),
    listings AS (SELECT l.* FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id WHERE l.institution_id=$1 AND l.withdrawn_at IS NULL
      AND (CASE WHEN $5::uuid IS NULL THEN l.deadline >= (now() AT TIME ZONE i.timezone)::date ELSE l.id=$5::uuid END)),
    pairs AS (SELECT s.department_id,s.year,s.student,${eligible("l", "s.student")} AS eligible,
        (l.department_id IS NULL OR l.department_id IN (${courseDepartments("s.student")})) AS explained,
        EXISTS (SELECT 1 FROM notice n JOIN institution ni ON ni.id=n.institution_id WHERE n.institution_id=$1 AND n.published_at IS NOT NULL
          AND (n.expires_on IS NULL OR n.expires_on >= (clock_timestamp() AT TIME ZONE ni.timezone)::date)
          AND strpos(lower(n.title||' '||n.body),lower(l.title))>0
          AND ((n.department_id IS NULL AND n.offering_id IS NULL AND n.section_id IS NULL) OR n.department_id IN (${courseDepartments("s.student")})
            OR n.offering_id IN (SELECT nr.offering_id FROM roster nr WHERE nr.institution_id=$1 AND nr.account_id=s.student AND nr.role='student' AND nr.ended_at IS NULL))) AS noticed,
        EXISTS (SELECT 1 FROM opportunity_application a WHERE a.institution_id=$1 AND a.listing_id=l.id AND a.student_id=s.student
          AND a.state IN ('submitted','shortlisted','offered','rejected')) AS applied,
        EXISTS (SELECT 1 FROM opportunity_application a WHERE a.institution_id=$1 AND a.listing_id=l.id AND a.student_id=s.student AND a.state='offered') AS offered
      FROM scoped s CROSS JOIN listings l)
    SELECT d.name AS department,g.year,g.students,g.pairs,g.eligible,g.explained,g.mismatched,g.noticed,g.applied,g.applied_ineligible,g.offered FROM (
      SELECT s.department_id,s.year,count(DISTINCT s.student)::int AS students,count(p.student)::int AS pairs,
        count(*) FILTER (WHERE p.eligible)::int AS eligible,count(*) FILTER (WHERE p.eligible AND p.explained)::int AS explained,
        count(*) FILTER (WHERE p.eligible IS DISTINCT FROM p.explained AND p.student IS NOT NULL)::int AS mismatched,
        count(*) FILTER (WHERE p.eligible AND p.noticed)::int AS noticed,count(*) FILTER (WHERE p.eligible AND p.applied)::int AS applied,
        count(*) FILTER (WHERE p.applied AND NOT p.eligible)::int AS applied_ineligible,count(*) FILTER (WHERE p.offered)::int AS offered
      FROM scoped s LEFT JOIN pairs p ON p.student=s.student GROUP BY s.department_id,s.year) g
    LEFT JOIN department d ON (d.institution_id,d.id)=($1,g.department_id)
    ORDER BY d.name NULLS LAST,g.year NULLS LAST`, [scope.institution, scope.account, scope.role, input.department, input.listing])).rows;
}

/** INV-006 choices: listings (open, or closed in the last year) and departments the caller may measure. */
export async function equityChoices(scope: Scope) {
  const allowed = ["admin", "principal", "hod"].includes(scope.role);
  if (!allowed) return { listings: [], departments: [] };
  const [listings, departments] = await Promise.all([
    db.query<{ id: string; title: string }>(`SELECT l.id,l.title||' · apply by '||to_char(l.deadline,'DD Mon YYYY') AS title FROM opportunity_listing l
      JOIN institution i ON i.id=l.institution_id WHERE l.institution_id=$1 AND l.withdrawn_at IS NULL
        AND l.deadline >= (now() AT TIME ZONE i.timezone)::date - 365
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
        AND ($3<>'hod' OR l.department_id IS NULL OR EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=$1 AND h.account_id=$2
          AND h.role='hod' AND h.ended_at IS NULL AND h.department_id=l.department_id))
      ORDER BY l.deadline DESC,l.id LIMIT 60`, [scope.institution, scope.account, scope.role]),
    db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m
      WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL AND ($3 IN ('admin','principal') OR m.department_id=d.id))
      ORDER BY d.name,d.id`, [scope.institution, scope.account, scope.role]),
  ]);
  return { listings: listings.rows, departments: departments.rows };
}
