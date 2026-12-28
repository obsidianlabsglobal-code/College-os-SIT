import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { notSuspendedSql } from "./suspension-sql";
import { batchVisible } from "./lab-batches";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// DH-021: a current HOD reviews sports activity in their department's scope. A team is in scope for department D when it
// is D's own team, or an open (all-student) team with a selected player who is a current student of D. A student of D is
// a current student taking a current course of D. Reviews and the away list never change the fixture, training or travel.
const unavailable = stale;

const studentOf = (student: string, dept: string) => `(EXISTS (SELECT 1 FROM membership dsm WHERE dsm.institution_id=$1 AND dsm.account_id=${student}
    AND dsm.role='student' AND dsm.ended_at IS NULL AND ${notSuspendedSql("$1",student)})
  AND EXISTS (SELECT 1 FROM roster dsr JOIN offering dso ON (dso.institution_id,dso.id)=(dsr.institution_id,dsr.offering_id)
    JOIN course dsc ON (dsc.institution_id,dsc.id)=(dso.institution_id,dso.course_id)
    WHERE dsr.institution_id=$1 AND dsr.account_id=${student} AND dsr.role='student' AND dsr.ended_at IS NULL AND dsc.department_id=${dept}))`;
const inScope = (team: string, dept: string) => `(NOT ${team}.external AND (${team}.department_id=${dept} OR (${team}.department_id IS NULL
  AND EXISTS (SELECT 1 FROM team_player isp WHERE (isp.institution_id,isp.team_id)=(${team}.institution_id,${team}.id) AND isp.state='selected'
    AND ${studentOf("isp.student_id", dept)}))))`;
/** The HOD's current departments, as `hd(department_id,name)`. */
const hodDepartments = `(SELECT m.department_id,d.name FROM membership m JOIN department d ON (d.institution_id,d.id)=(m.institution_id,m.department_id)
  WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL AND d.active AND ${notSuspendedSql("$1","$2")}) hd`;

/** Classes and published exams that the department's selected players on `teams` have during `slot`. */
const clashes = (teams: string, slot: string) => `coalesce((SELECT json_agg(json_build_object('student',${studentName("$1", "cu.id", "cu.name")},'kind',k.kind,'title',k.title,'starts_at',k.starts_at)
    ORDER BY k.starts_at,${studentName("$1", "cu.id", "cu.name")},k.title) FROM team_player cp JOIN "user" cu ON cu.id=cp.student_id
  JOIN LATERAL (
    SELECT 'class' AS kind,kc.name || ' · ' || ks.name AS title,lower(s.slot) AS starts_at FROM roster r
      JOIN class_session s ON (s.institution_id,s.offering_id)=(r.institution_id,r.offering_id) AND s.state IN ('published','conducted') AND s.slot && ${slot}
      JOIN offering ko ON (ko.institution_id,ko.id)=(s.institution_id,s.offering_id) JOIN course kc ON (kc.institution_id,kc.id)=(ko.institution_id,ko.course_id)
      JOIN section ks ON (ks.institution_id,ks.id)=(ko.institution_id,ko.section_id)
      WHERE r.institution_id=cp.institution_id AND r.account_id=cp.student_id AND r.role='student' AND r.ended_at IS NULL
    UNION ALL
    SELECT 'exam',x.title,lower(x.slot) FROM roster r
      JOIN exam_sitting x ON (x.institution_id,x.offering_id)=(r.institution_id,r.offering_id) AND x.state='published' AND x.slot && ${slot}
      WHERE r.institution_id=cp.institution_id AND r.account_id=cp.student_id AND r.role='student' AND r.ended_at IS NULL) k ON true
  WHERE cp.institution_id=$1 AND cp.team_id=ANY(${teams}) AND cp.state='selected' AND ${studentOf("cp.student_id", "hd.department_id")}),'[]')`;
const latestReview = (column: "fixture_id" | "training_id", id: string) => `(SELECT json_build_object('decision',v.decision,'reason',v.reason,
    'reviewed_at',v.reviewed_at,'reviewer',vu.name) FROM sport_department_review v JOIN "user" vu ON vu.id=v.reviewed_by
  WHERE v.institution_id=$1 AND v.${column}=${id} AND v.department_id=hd.department_id ORDER BY v.reviewed_at DESC,v.id LIMIT 1)`;

export type Clash = { student: string; kind: "class" | "exam"; title: string; starts_at: string };
export type Review = { decision: "reviewed" | "concern"; reason: string | null; reviewed_at: string; reviewer: string };
export type OversightTeam = { id: string; department_id: string; department: string; name: string; sport: string; team_department: string | null;
  coach: string | null; members: string[] };
export type OversightActivity = { kind: "fixture" | "training"; id: string; department_id: string; department: string; title: string; detail: string;
  venue: string; starts_at: Date; ends_at: Date; review: Review | null; clashes: Clash[] };

/** For a current HOD: in-scope teams with their department's selected players, and the upcoming fixtures and training to review. */
export async function sportOversight(scope: Scope) {
  if (scope.role !== "hod") return { teams: [] as OversightTeam[], activities: [] as OversightActivity[] };
  const key = [scope.institution, scope.account];
  const [teams, fixtures, training] = await Promise.all([
    db.query<OversightTeam>(`SELECT t.id,hd.department_id,hd.name AS department,t.name,t.sport,td.name AS team_department,cu.name AS coach,
        coalesce((SELECT array_agg(${studentName("$1", "pu.id", "pu.name")} ORDER BY ${studentName("$1", "pu.id", "pu.name")}) FROM team_player p JOIN "user" pu ON pu.id=p.student_id
          WHERE (p.institution_id,p.team_id)=(t.institution_id,t.id) AND p.state='selected' AND ${studentOf("p.student_id", "hd.department_id")}),'{}') AS members
      FROM ${hodDepartments} JOIN sport_team t ON t.institution_id=$1 AND ${inScope("t", "hd.department_id")}
      LEFT JOIN department td ON (td.institution_id,td.id)=(t.institution_id,t.department_id) LEFT JOIN "user" cu ON cu.id=t.coach_id
      ORDER BY hd.name,t.sport,t.name LIMIT 200`, key),
    db.query<OversightActivity>(`SELECT 'fixture' AS kind,f.id,hd.department_id,hd.name AS department,h.name || ' v ' || a.name AS title,s.name AS detail,
        r.name AS venue,lower(f.slot) AS starts_at,upper(f.slot) AS ends_at,${latestReview("fixture_id", "f.id")} AS review,
        ${clashes("ARRAY[f.home_team_id,f.away_team_id]", "f.slot")} AS clashes
      FROM ${hodDepartments} JOIN sport_fixture f ON f.institution_id=$1 AND f.state='scheduled' AND upper(f.slot) > clock_timestamp()
      JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id) JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
      JOIN sport_tournament s ON (s.institution_id,s.id)=(f.institution_id,f.tournament_id) JOIN campus_resource r ON (r.institution_id,r.id)=(f.institution_id,f.venue_id)
      WHERE ${inScope("h", "hd.department_id")} OR ${inScope("a", "hd.department_id")} ORDER BY lower(f.slot),f.id LIMIT 200`, key),
    db.query<OversightActivity>(`SELECT 'training' AS kind,x.id,hd.department_id,hd.name AS department,t.name || ' training' AS title,t.sport AS detail,
        r.name AS venue,lower(x.slot) AS starts_at,upper(x.slot) AS ends_at,${latestReview("training_id", "x.id")} AS review,
        ${clashes("ARRAY[t.id]", "x.slot")} AS clashes
      FROM ${hodDepartments} JOIN team_training x ON x.institution_id=$1 AND upper(x.slot) > clock_timestamp()
      JOIN sport_team t ON (t.institution_id,t.id)=(x.institution_id,x.team_id) AND ${inScope("t", "hd.department_id")}
      JOIN campus_resource r ON (r.institution_id,r.id)=(x.institution_id,x.venue_id) ORDER BY lower(x.slot),x.id LIMIT 200`, key),
  ]);
  const activities = [...fixtures.rows, ...training.rows].sort((p, q) => +p.starts_at - +q.starts_at);
  return { teams: teams.rows, activities };
}

const reviewInput = z.object({ kind: z.enum(["fixture", "training"]), id: z.uuid(), department: z.uuid(), decision: z.enum(["reviewed", "concern"]),
  reason: z.string().trim().max(500).optional() });
/** Marks an upcoming in-scope fixture or training session reviewed, or flags a concern with a reason. */
export async function reviewSportActivity(scope: Scope, raw: unknown) {
  const input = reviewInput.parse(raw);
  const reason = input.reason || null;
  if (input.decision === "concern" && !reason) throw new WorkflowError("Give a reason for the concern, for example the class or exam it clashes with.");
  if (scope.role !== "hod") throw onlyFor("hod");
  return transaction(async client => {
    const { rowCount: post } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3
      AND ended_at IS NULL FOR SHARE`, [scope.institution, scope.account, input.department]);
    if (!post) throw unavailable();
    const target = input.kind === "fixture"
      ? `SELECT 1 FROM (SELECT $3::uuid AS department_id) hd JOIN sport_fixture f ON f.institution_id=$1 AND f.id=$2
          JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id) JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
          WHERE (${inScope("h", "hd.department_id")} OR ${inScope("a", "hd.department_id")}) AND f.state='scheduled' AND upper(f.slot) > clock_timestamp() FOR SHARE OF f`
      : `SELECT 1 FROM (SELECT $3::uuid AS department_id) hd JOIN team_training x ON x.institution_id=$1 AND x.id=$2
          JOIN sport_team t ON (t.institution_id,t.id)=(x.institution_id,x.team_id)
          WHERE ${inScope("t", "hd.department_id")} AND upper(x.slot) > clock_timestamp()`;
    if (!(await client.query(target, [scope.institution, input.id, input.department])).rowCount) throw unavailable();
    await client.query(`INSERT INTO sport_department_review (institution_id,department_id,fixture_id,training_id,decision,reason,reviewed_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [scope.institution, input.department, input.kind === "fixture" ? input.id : null,
      input.kind === "training" ? input.id : null, input.decision, reason, scope.account]);
    await audit(client, scope, input.id, `sport.${input.kind}_${input.decision === "concern" ? "concern_flagged" : "reviewed"}`);
  });
}

export type AwayStudent = { student: string; department: string; team: string; activity: "match" | "travel"; detail: string;
  starts_at: Date; ends_at: Date; classes: { title: string; starts_at: string }[] };
/** For a current HOD: their department's students away for an in-scope team's match or approved travel on a college-local day. */
export async function studentsAwayForSport(scope: Scope, day: unknown) {
  const date = z.iso.date().parse(day);
  if (!["hod","faculty"].includes(scope.role)) return [];
  const departments=scope.role==="hod" ? hodDepartments : `(SELECT DISTINCT d.id AS department_id,d.name FROM roster r
    JOIN membership m USING (institution_id,account_id,role)
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL
      AND ${notSuspendedSql("$1","$2")}) hd`;
  const teaching=scope.role==="faculty" ? `AND s.faculty_id=$2
    AND EXISTS (SELECT 1 FROM roster tr WHERE tr.institution_id=$1 AND tr.offering_id=s.offering_id
      AND tr.account_id=$2 AND tr.role='faculty' AND tr.ended_at IS NULL)` : "";
  const missed = (range: string) => `coalesce((SELECT json_agg(json_build_object('title',kc.name || ' · ' || ks.name,'starts_at',lower(s.slot)) ORDER BY lower(s.slot))
    FROM roster r JOIN class_session s ON (s.institution_id,s.offering_id)=(r.institution_id,r.offering_id) AND s.state IN ('published','conducted') AND s.slot && ${range}
    JOIN offering ko ON (ko.institution_id,ko.id)=(s.institution_id,s.offering_id) JOIN course kc ON (kc.institution_id,kc.id)=(ko.institution_id,ko.course_id)
    JOIN section ks ON (ks.institution_id,ks.id)=(ko.institution_id,ko.section_id)
    WHERE r.institution_id=$1 AND r.account_id=u.id AND r.role='student' AND r.ended_at IS NULL AND ${batchVisible("s","u.id")} ${teaching}),'[]')`;
  const relevant=(range:string)=>scope.role==="faculty" ? `AND jsonb_array_length((${missed(range)})::jsonb)>0` : "";
  return (await db.query<AwayStudent>(`WITH w AS (SELECT tstzrange($3::date::timestamp AT TIME ZONE i.timezone,($3::date+1)::timestamp AT TIME ZONE i.timezone) AS day
      FROM institution i WHERE i.id=$1)
    SELECT ${studentName("$1", "u.id", "u.name")} AS student,hd.name AS department,t.name AS team,'match' AS activity,h.name || ' v ' || a.name AS detail,
      lower(f.slot) AS starts_at,upper(f.slot) AS ends_at,${missed("(f.slot * w.day)")} AS classes
    FROM w,${departments} JOIN sport_fixture f ON f.institution_id=$1 AND f.state<>'cancelled'
      JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id) JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
      JOIN sport_team t ON (t.institution_id,t.id)=(f.institution_id,f.home_team_id) OR (t.institution_id,t.id)=(f.institution_id,f.away_team_id)
      JOIN team_player p ON (p.institution_id,p.team_id)=(t.institution_id,t.id) AND p.state='selected' JOIN "user" u ON u.id=p.student_id
    WHERE f.slot && w.day AND ${inScope("t", "hd.department_id")} AND ${studentOf("p.student_id", "hd.department_id")} ${relevant("(f.slot * w.day)")}
    UNION ALL
    SELECT ${studentName("$1", "u.id", "u.name")},hd.name,t.name,'travel',st.destination || ' · ' || tr.name,lower(st.journey),upper(st.journey),${missed("(st.journey * w.day)")}
    FROM w,${departments} JOIN sport_travel st ON st.institution_id=$1 AND st.state='approved'
      JOIN sport_team t ON (t.institution_id,t.id)=(st.institution_id,st.team_id) JOIN sport_tournament tr ON (tr.institution_id,tr.id)=(st.institution_id,st.tournament_id)
      JOIN sport_traveller x ON (x.institution_id,x.travel_id)=(st.institution_id,st.id) JOIN "user" u ON u.id=x.student_id
    WHERE st.journey && w.day AND ${inScope("t", "hd.department_id")} AND ${studentOf("x.student_id", "hd.department_id")} ${relevant("(st.journey * w.day)")}
    ORDER BY department,starts_at,student LIMIT 500`, [scope.institution, scope.account, date])).rows;
}

/** Department reviews beside the sports page's fixtures and training: the office, the coaches of the teams and the official read them. */
export async function departmentReviews(scope: Scope, ids: string[]) {
  if (!ids.length || !["admin", "faculty", "hod"].includes(scope.role)) return new Map<string, (Review & { department: string })[]>();
  const { rows } = await db.query<Review & { department: string; activity: string }>(`SELECT DISTINCT ON (coalesce(v.fixture_id,v.training_id),v.department_id)
      coalesce(v.fixture_id,v.training_id) AS activity,d.name AS department,v.decision,v.reason,v.reviewed_at,vu.name AS reviewer
    FROM sport_department_review v JOIN department d ON (d.institution_id,d.id)=(v.institution_id,v.department_id) JOIN "user" vu ON vu.id=v.reviewed_by
    LEFT JOIN sport_fixture f ON (f.institution_id,f.id)=(v.institution_id,v.fixture_id) LEFT JOIN team_training x ON (x.institution_id,x.id)=(v.institution_id,v.training_id)
    JOIN membership m ON m.institution_id=v.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
    WHERE v.institution_id=$1 AND coalesce(v.fixture_id,v.training_id)=ANY($4::uuid[]) AND ($3='admin' OR f.official_id=$2
      OR EXISTS (SELECT 1 FROM sport_team ct WHERE ct.institution_id=v.institution_id AND ct.coach_id=$2 AND ct.id IN (f.home_team_id,f.away_team_id,x.team_id)))
    ORDER BY coalesce(v.fixture_id,v.training_id),v.department_id,v.reviewed_at DESC,v.id`, [scope.institution, scope.account, scope.role, ids.slice(0, 400)]);
  const map = new Map<string, (Review & { department: string })[]>();
  for (const { activity, ...review } of rows) map.set(activity, [...(map.get(activity) ?? []), review]);
  return map;
}
