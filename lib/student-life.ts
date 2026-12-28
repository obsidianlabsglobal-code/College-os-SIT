import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { labReaderAllowed, participantStudents } from "./outcomes";
import { ownClubMemberships } from "./club-views";
import { clubRecords } from "./club-records";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// SL-014: opt-in study groups inside an offering, open to its current students. SL-009: a student's own profile
// fields with a visibility choice (private, teachers, classmates); teachers include the current mentor.
const unavailable = stale;
// A listed group member must still be a student here and still on the group's course (security review, 28 Nov).
const currentMember = `EXISTS (SELECT 1 FROM membership cm JOIN roster cr ON cr.institution_id=cm.institution_id AND cr.account_id=cm.account_id
  AND cr.role='student' AND cr.ended_at IS NULL WHERE cm.institution_id=x.institution_id AND cm.account_id=x.student_id AND cm.role='student'
  AND cm.ended_at IS NULL AND cr.offering_id=g.offering_id)`;
const enrolled = (offering: string) => `EXISTS (SELECT 1 FROM roster r JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id
  AND m.role='student' AND m.ended_at IS NULL WHERE r.institution_id=$1 AND r.offering_id=${offering} AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL)`;

export type StudyGroup = { id: string; name: string; course: string; offering_id: string; capacity: number; members: { id: string | null; name: string }[]; joined: boolean };
export async function studyGroups(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<StudyGroup>(`SELECT g.id,g.name,c.name||' · '||s.name AS course,g.offering_id,g.capacity,
      coalesce((SELECT json_agg(json_build_object('id',CASE WHEN v.shown THEN u.id END,'name',CASE WHEN v.shown THEN ${studentName("$1", "u.id", "u.name")} ELSE 'A classmate' END) ORDER BY NOT v.shown,${studentName("$1", "u.id", "u.name")})
        FROM study_group_member x JOIN "user" u ON u.id=x.student_id
        CROSS JOIN LATERAL (SELECT x.student_id=$2 OR coalesce((SELECT p.discoverable FROM account_preference p WHERE p.institution_id=x.institution_id AND p.account_id=x.student_id),true) AS shown) v
        WHERE (x.institution_id,x.group_id)=(g.institution_id,g.id) AND ${currentMember}),'[]') AS members,
      EXISTS (SELECT 1 FROM study_group_member x WHERE (x.institution_id,x.group_id)=(g.institution_id,g.id) AND x.student_id=$2) AS joined
    FROM study_group g JOIN offering o ON (o.institution_id,o.id)=(g.institution_id,g.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE g.institution_id=$1 AND ${enrolled("g.offering_id")} ORDER BY c.name,g.name`, [scope.institution, scope.account])).rows;
}

const groupInput = z.object({ offering: z.uuid(), name: z.string().trim().min(1).max(80), capacity: z.coerce.number().int().min(2).max(30) });
export function createStudyGroup(scope: Scope, raw: unknown) {
  const input = groupInput.parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO study_group (institution_id,offering_id,name,capacity,created_by)
        SELECT $1,$3,$4,$5,$2 WHERE ${enrolled("$3")} RETURNING id`, [scope.institution, scope.account, input.offering, input.name, input.capacity]);
      if (!row) throw new WorkflowError("Choose a course you are enrolled in.");
      await client.query("INSERT INTO study_group_member (institution_id,group_id,student_id) VALUES ($1,$2,$3)", [scope.institution, row.id, scope.account]);
      await audit(client, scope, row.id, "study_group.created");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("A group with this name already exists for the course.");
      throw error;
    }
  });
}

export function joinStudyGroup(scope: Scope, id: unknown) {
  const group = z.uuid().parse(id);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    const { rows: [g] } = await client.query<{ offering_id: string; capacity: number }>(
      "SELECT offering_id,capacity FROM study_group WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, group]);
    if (!g || !(await client.query(`SELECT ${enrolled("$3")} AS ok`, [scope.institution, scope.account, g.offering_id])).rows[0].ok) throw unavailable();
    const { rows: [n] } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM study_group_member x JOIN study_group g ON (g.institution_id,g.id)=(x.institution_id,x.group_id)
      WHERE x.institution_id=$1 AND x.group_id=$2 AND ${currentMember}`, [scope.institution, group]);
    if (n.n >= g.capacity) throw new WorkflowError("This group is full.");
    const added = await client.query("INSERT INTO study_group_member (institution_id,group_id,student_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [scope.institution, group, scope.account]);
    if (!added.rowCount) throw new WorkflowError("You are already in this group.");
    await audit(client, scope, group, "study_group.joined");
  });
}

export function leaveStudyGroup(scope: Scope, id: unknown) {
  const group = z.uuid().parse(id);
  return transaction(async client => {
    const { rowCount } = await client.query("DELETE FROM study_group_member WHERE institution_id=$1 AND group_id=$2 AND student_id=$3", [scope.institution, group, scope.account]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, group, "study_group.left");
  });
}

export type Profile = { student_id: string; name: string; bio: string; interests: string; visibility: "private" | "teachers" | "classmates" };
// A shared course: both on its current roster, in a switched-on department, and the subject still an active student.
const shares = `EXISTS (SELECT 1 FROM roster a JOIN roster b ON (b.institution_id,b.offering_id)=(a.institution_id,a.offering_id)
  JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
  WHERE a.institution_id=p.institution_id AND a.account_id=p.student_id AND a.role='student' AND a.ended_at IS NULL
    AND b.account_id=$2 AND b.role=$3 AND b.ended_at IS NULL)`;
const subjectActive = `EXISTS (SELECT 1 FROM membership sm WHERE sm.institution_id=p.institution_id AND sm.account_id=p.student_id AND sm.role='student' AND sm.ended_at IS NULL)`;
/** Self; a current teacher of a shared course or the current mentor when shared with teachers or classmates;
 * a classmate in a shared course when shared with classmates. */
export async function readProfile(scope: Scope, student: string) {
  return (await db.query<Profile>(`SELECT p.student_id,${studentName("$1", "u.id", "u.name")} AS name,p.bio,p.interests,p.visibility FROM student_profile p JOIN "user" u ON u.id=p.student_id
    JOIN membership me ON me.institution_id=p.institution_id AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL
    WHERE p.institution_id=$1 AND p.student_id=$4 AND ${subjectActive} AND (p.student_id=$2
      OR ($3='faculty' AND p.visibility IN ('teachers','classmates') AND (${shares} OR EXISTS (SELECT 1 FROM mentor_assignment ma
        WHERE ma.institution_id=p.institution_id AND ma.student_id=p.student_id AND ma.mentor_id=$2 AND ma.ended_at IS NULL)))
      OR ($3='student' AND p.visibility='classmates' AND ${shares}))`, [scope.institution, scope.account, scope.role, student])).rows[0] ?? null;
}

/** Profiles the caller may read under readProfile's rule whose owners also left discovery on and listed interests;
 * never the caller's own. Read-only and capped, for suggesting collaborators. */
export async function discoverableProfiles(scope: Scope, limit = 100) {
  return (await db.query<Pick<Profile, "student_id" | "name" | "interests">>(`SELECT p.student_id,${studentName("$1", "u.id", "u.name")} AS name,p.interests FROM student_profile p JOIN "user" u ON u.id=p.student_id
    JOIN membership me ON me.institution_id=p.institution_id AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL
    WHERE p.institution_id=$1 AND p.student_id<>$2 AND ${subjectActive} AND p.interests<>''
      AND coalesce((SELECT ap.discoverable FROM account_preference ap WHERE ap.institution_id=p.institution_id AND ap.account_id=p.student_id),true)
      AND (($3='faculty' AND p.visibility IN ('teachers','classmates') AND (${shares} OR EXISTS (SELECT 1 FROM mentor_assignment ma
        WHERE ma.institution_id=p.institution_id AND ma.student_id=p.student_id AND ma.mentor_id=$2 AND ma.ended_at IS NULL)))
      OR ($3='student' AND p.visibility='classmates' AND ${shares}))
    ORDER BY name,p.student_id LIMIT $4`, [scope.institution, scope.account, scope.role, Math.min(Math.max(1, Math.trunc(limit)), 200)])).rows;
}

const profileInput = z.object({ bio: z.string().trim().max(1000), interests: z.string().trim().max(300), visibility: z.enum(["private", "teachers", "classmates"]) });
export function saveProfile(scope: Scope, raw: unknown) {
  const input = profileInput.parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    const { rowCount } = await client.query(`INSERT INTO student_profile (institution_id,student_id,bio,interests,visibility)
      SELECT $1,$2,$3,$4,$5 WHERE EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL)
      ON CONFLICT (institution_id,student_id) DO UPDATE SET bio=EXCLUDED.bio,interests=EXCLUDED.interests,visibility=EXCLUDED.visibility,updated_at=clock_timestamp()`,
    [scope.institution, scope.account, input.bio, input.interests, input.visibility]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, scope.institution, "profile.updated", undefined, scope.account);
  });
}

/** SL-010: interests edited from Settings. They are the same profile field, so the description and visibility are kept. */
export function saveInterests(scope: Scope, raw: unknown) {
  const { interests } = profileInput.pick({ interests: true }).parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    const { rowCount } = await client.query(`INSERT INTO student_profile (institution_id,student_id,interests)
      SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL)
      ON CONFLICT (institution_id,student_id) DO UPDATE SET interests=EXCLUDED.interests,updated_at=clock_timestamp()`,
    [scope.institution, scope.account, interests]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, scope.institution, "profile.updated", undefined, scope.account);
  });
}

// SL-013: portfolio entries are references to verified records the student owns — issued certificates, accepted team
// milestone evidence and published results. Readers follow the profile visibility (readProfile).
// `place` (AGST-015) is the entry's position in the student's saved order, null when not included.
export type PortfolioEntry = { source: "certificate" | "milestone" | "result" | "participation"; source_id: string; title: string; detail: string; included: boolean; place: number | null };
export async function portfolioCandidates(scope: Scope, student = scope.account, reader: typeof db | PoolClient = db) {
  const { rows } = await reader.query<PortfolioEntry>(`WITH items AS (
      SELECT 'certificate'::text AS source,k.id AS source_id,'Certificate: '||k.kind AS title,'Issued '||to_char(k.issued_at AT TIME ZONE 'Asia/Kolkata','DD Mon YYYY') AS detail
        FROM certificate k WHERE k.institution_id=$1 AND k.student_id=$2 AND k.state='issued'
      UNION ALL SELECT 'milestone',e.id,'Project milestone: '||m.title,'Accepted · '||t.name
        FROM milestone_evidence e JOIN team_milestone m ON (m.institution_id,m.id)=(e.institution_id,e.milestone_id)
        JOIN project_team t ON (t.institution_id,t.id)=(e.institution_id,e.team_id)
        JOIN team_member tm ON (tm.institution_id,tm.team_id)=(t.institution_id,t.id) AND tm.student_id=$2
        WHERE e.institution_id=$1 AND e.review='accepted'
      UNION ALL SELECT DISTINCT ON (s.id) 'result',s.id,'Result: '||a.title,g.marks||'/'||a.max_marks
        FROM submission s JOIN assignment a ON (a.institution_id,a.id)=(s.institution_id,s.assignment_id)
        JOIN grade g ON (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NOT NULL
        WHERE s.institution_id=$1 AND s.student_id=$2
      UNION ALL SELECT 'participation',f.id,'Played: '||h.name||' v '||a.name,f.home_score||'–'||f.away_score||' · '||st.name
        FROM fixture_participant p JOIN sport_fixture f ON (f.institution_id,f.id)=(p.institution_id,p.fixture_id) AND f.state='completed'
        JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id) JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
        JOIN sport_tournament st ON (st.institution_id,st.id)=(f.institution_id,f.tournament_id)
        WHERE p.institution_id=$1 AND p.student_id=$2),
    chosen AS (SELECT source,source_id,row_number() OVER (ORDER BY position NULLS LAST,added_at,source,source_id)::int AS place
      FROM portfolio_item WHERE institution_id=$1 AND student_id=$2)
    SELECT i.*,c.place IS NOT NULL AS included,c.place FROM items i LEFT JOIN chosen c ON c.source=i.source AND c.source_id=i.source_id
    ORDER BY i.source,i.title`, [scope.institution, student]);
  return rows;
}

// CR-037: research contributions the named reviewer verified, while the student's consent stands (lib/research-records.ts).
// They are always shown; withdrawing consent removes them at once. Kept apart from portfolioCandidates so its callers are unchanged.
export type PortfolioListing = Omit<PortfolioEntry, "source"> & { source: PortfolioEntry["source"] | "contribution" | "club" | "skill" };
export async function verifiedContributions(scope: Scope, student = scope.account) {
  return (await db.query<PortfolioListing>(`SELECT 'contribution' AS source,c.id AS source_id,'Research contribution: '||c.title AS title,
      'Verified by '||r.name||' · '||to_char(c.reviewed_at AT TIME ZONE 'Asia/Kolkata','DD Mon YYYY') AS detail,true AS included
    FROM research_contribution c JOIN "user" r ON r.id=c.reviewer_id
    WHERE c.institution_id=$1 AND c.student_id=$2 AND c.state='verified' AND c.withdrawn_at IS NULL ORDER BY c.reviewed_at DESC,c.id`,
  [scope.institution, student])).rows;
}

// SL-013: club achievements the club verified, read through the CLUBVERSE readers as the student would see them (active
// membership in an active club). Only the student's own verified claims are returned.
export async function clubAchievementCandidates(scope: Scope, student = scope.account): Promise<PortfolioListing[]> {
  const self: Scope = { institution: scope.institution, account: student, role: "student" };
  const clubs = (await ownClubMemberships(self)).filter(m => m.state === "active");
  const achievements = (await Promise.all(clubs.map(c => clubRecords(self, c.club_id))))
    .flatMap(r => r.achievements.filter(a => a.mine && a.decision === "verified"));
  if (!achievements.length) return [];
  const { rows } = await db.query<{ source_id: string; position: number | null }>("SELECT source_id,position FROM portfolio_item WHERE institution_id=$1 AND student_id=$2 AND source='club'",
    [scope.institution, student]);
  const included = new Map(rows.map(r => [r.source_id, r.position]));
  return achievements.map(a => ({ source: "club", source_id: a.id, title: `Club achievement: ${a.title}`, detail: `Verified by the club · ${a.source}`,
    included: included.has(a.id), place: included.get(a.id) ?? null }));
}

// SL-013: skills the student lists (CR career goals) that are linked to a record included in the portfolio.
async function evidencedSkills(scope: Scope, student: string, shown: PortfolioListing[]): Promise<PortfolioListing[]> {
  const { rows } = await db.query<{ id: string; skill: string; source: string; source_id: string }>(`SELECT t.id,t.skill,e.source,e.source_id
    FROM career_skill_target t JOIN career_skill_evidence e ON (e.institution_id,e.student_id,e.target_id)=(t.institution_id,t.student_id,t.id)
    WHERE t.institution_id=$1 AND t.student_id=$2 ORDER BY lower(t.skill),t.id LIMIT 30`, [scope.institution, student]);
  return rows.flatMap(row => {
    const evidence = shown.find(e => e.included && e.source === row.source && e.source_id === row.source_id);
    return evidence ? [{ source: "skill" as const, source_id: row.id, title: `Skill: ${row.skill}`, detail: `Shown by ${evidence.title}`, included: true, place: null }] : [];
  });
}

/** SL-013: the profile's portfolio. The owner sees every candidate (to include or remove), with club achievements and
 * evidenced skills; another reader sees what the student included, under the same visibility as portfolio(). */
export async function portfolioView(scope: Scope, student: string): Promise<PortfolioListing[] | null> {
  const own = scope.role === "student" && student === scope.account;
  const base = own ? [...await portfolioCandidates(scope), ...await verifiedContributions(scope)] : await portfolio(scope, student);
  if (!base) return null;
  const clubs = (await clubAchievementCandidates(scope, student)).filter(e => own || e.included);
  return [...base, ...clubs, ...await evidencedSkills(scope, student, [...base, ...clubs])];
}

/** The student's own curation, or another reader's view when the profile is visible to them. */
export async function portfolio(scope: Scope, student: string): Promise<PortfolioListing[] | null> {
  if (student !== scope.account && !(await readProfile(scope, student))) return null;
  if (scope.role !== "student" && student === scope.account) return null;
  const [chosen, contributions] = await Promise.all([portfolioCandidates(scope, student), verifiedContributions(scope, student)]);
  return [...inSavedOrder(chosen), ...contributions];
}

/** AGST-015: the included entries in the student's saved order. */
export const inSavedOrder = <T extends { included: boolean; place: number | null }>(entries: T[]) =>
  entries.filter(e => e.included).sort((a, b) => a.place! - b.place!);

/** AGST-015: saves the order of the student's own portfolio. `order` must list exactly the entries now included. */
export async function orderPortfolio(scope: Scope, raw: unknown) {
  const input = z.object({ order: z.array(z.string().regex(/^(certificate|milestone|result|participation|club):[0-9a-f-]{36}$/)).min(1).max(200) }).strict().parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    const { rowCount: member } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
    if (!member) throw unavailable();
    const { rows } = await client.query<{ key: string }>("SELECT source||':'||source_id AS key FROM portfolio_item WHERE institution_id=$1 AND student_id=$2 FOR UPDATE", [scope.institution, scope.account]);
    const current = new Set(rows.map(row => row.key));
    if (new Set(input.order).size !== input.order.length || input.order.length !== current.size || input.order.some(key => !current.has(key)))
      throw new WorkflowError("Your portfolio changed since this order was prepared. Refresh and try again.");
    await client.query(`UPDATE portfolio_item p SET position=o.place FROM unnest($3::text[]) WITH ORDINALITY o(key,place)
      WHERE p.institution_id=$1 AND p.student_id=$2 AND p.source||':'||p.source_id=o.key`, [scope.institution, scope.account, input.order]);
    // The first entry stands for the reorder; the actor is the owner. Metadata only.
    await audit(client, scope, input.order[0].split(":")[1], "portfolio.ordered");
  });
}

export async function setPortfolioItem(scope: Scope, raw: unknown) {
  const input = z.object({ source: z.enum(["certificate", "milestone", "result", "participation", "club"]), id: z.uuid(), include: z.boolean() }).parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    const candidates = input.source === "club" ? await clubAchievementCandidates(scope) : await portfolioCandidates(scope);
    const eligible = candidates.some(e => e.source === input.source && e.source_id === input.id);
    if (!eligible) throw new WorkflowError("Only your own verified records can be added.");
    if (input.include) await client.query("INSERT INTO portfolio_item (institution_id,student_id,source,source_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [scope.institution, scope.account, input.source, input.id]);
    else await client.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND student_id=$2 AND source=$3 AND source_id=$4", [scope.institution, scope.account, input.source, input.id]);
    await audit(client, scope, input.id, input.include ? "portfolio.added" : "portfolio.removed");
  });
}

/** INV-001 / INV-014: words (three letters or more) from a student's own profile interests, for the keyword baseline of
 * opt-in lab measurements. SQL fragment over $1 institution; used only inside aggregate count readers. */
export const interestWords = (student: string) => `SELECT DISTINCT iw FROM student_profile ip,
  regexp_split_to_table(lower(ip.interests),'[^[:alnum:]]+') iw
  WHERE ip.institution_id=$1 AND ip.student_id=${student} AND length(iw) >= 3 AND iw NOT IN ('and','the','for','with','from','into')`;

/** INV-001: verified outcomes of opted-in students — issued certificates, accepted team milestone evidence and accepted
 * (offered) applications. Counts only, for an active admin or principal, or the head of the filtered department. */
export async function verifiedOutcomeCounts(scope: Scope, students: string[], department: string | null = null) {
  if (!(await labReaderAllowed(scope, department))) return null;
  const { rows: [row] } = await db.query<{ participants: number; certificates: number; milestones: number; offers: number; with_any: number }>(
    `WITH students AS (${participantStudents}), per AS (SELECT s.student,
      (SELECT count(*) FROM certificate k WHERE k.institution_id=$1 AND k.student_id=s.student AND k.state='issued')::int AS certificates,
      (SELECT count(DISTINCT e.id) FROM milestone_evidence e JOIN team_member tm ON (tm.institution_id,tm.team_id)=(e.institution_id,e.team_id)
        WHERE e.institution_id=$1 AND tm.student_id=s.student AND e.review='accepted')::int AS milestones,
      (SELECT count(*) FROM opportunity_application a WHERE a.institution_id=$1 AND a.student_id=s.student AND a.state='offered')::int AS offers
      FROM students s)
    SELECT count(*)::int AS participants,coalesce(sum(certificates),0)::int AS certificates,coalesce(sum(milestones),0)::int AS milestones,
      coalesce(sum(offers),0)::int AS offers,count(*) FILTER (WHERE certificates+milestones+offers>0)::int AS with_any FROM per`,
  [scope.institution, scope.account, scope.role, department, students]);
  return row;
}
