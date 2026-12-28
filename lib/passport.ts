import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { kindLabel, type CertificateKind } from "./certificates";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { portfolioCandidates } from "./student-life";
import { studentName } from "./student-name";

// INV-012: verified skill and achievement passport. The student (learner control) picks records that issuers have
// already verified, shares one link with an expiry and can revoke it at any time. Issuers keep control: the public
// check re-reads every source record, so a certificate the office revoked shows as revoked and a result that was
// revised, a milestone no longer accepted or a cancelled fixture shows as no longer valid. Only a SHA-256 fingerprint
// of the 32-byte link token is stored; the link is shown to the student once.
export const passportSources = ["certificate", "milestone", "result", "participation"] as const;
export type PassportSource = (typeof passportSources)[number];
export type ItemStatus = "valid" | "revoked" | "invalid";
export const passportLimits = { items: 20, active: 10, perDay: 20, checksPerHour: 120, days: [7, 30, 90, 365] } as const;
export const statusLabel: Record<ItemStatus, string> = { valid: "Valid", revoked: "Revoked by the issuer", invalid: "No longer valid" };

const unavailable = () => new WorkflowError("This passport action is unavailable.");
const activeStudent = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const fingerprint = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

type Wanted = { source: PassportSource; id: string; revision?: number };
export type Fact = { title: string; detail: string; issuer: string; issued_on: string; revision: number; status: ItemStatus; reason: string };
const key = (source: string, id: string) => `${source}:${id}`;

/** Current state of the student's own source records. Records not owned by the student come back as missing. */
async function facts(institution: string, student: string, wanted: Wanted[]) {
  const ids = (source: PassportSource) => [...new Set(wanted.filter(w => w.source === source).map(w => w.id))];
  const none = { rows: [] as never[] };
  const [certs, milestones, results, fixtures] = await Promise.all([
    ids("certificate").length ? db.query<{ id: string; kind: CertificateKind; state: string; institution: string; issued_on: string }>(
      `SELECT k.id,k.kind,k.state,i.name AS institution,to_char(k.issued_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS issued_on
       FROM certificate k JOIN institution i ON i.id=k.institution_id
       WHERE k.institution_id=$1 AND k.student_id=$2 AND k.id=ANY($3::uuid[]) AND k.state<>'draft'`, [institution, student, ids("certificate")]) : none,
    ids("milestone").length ? db.query<{ id: string; title: string; team: string; course: string; review: string; reviewer: string | null; institution: string; issued_on: string; member: boolean }>(
      `SELECT e.id,m.title,t.name AS team,c.name AS course,e.review,ru.name AS reviewer,i.name AS institution,
         to_char(coalesce(e.reviewed_at,e.submitted_at) AT TIME ZONE i.timezone,'YYYY-MM-DD') AS issued_on,
         EXISTS (SELECT 1 FROM team_member tm WHERE (tm.institution_id,tm.team_id)=(e.institution_id,e.team_id) AND tm.student_id=$2) AS member
       FROM milestone_evidence e JOIN team_milestone m ON (m.institution_id,m.id)=(e.institution_id,e.milestone_id)
       JOIN project_team t ON (t.institution_id,t.id)=(e.institution_id,e.team_id)
       JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
       JOIN institution i ON i.id=e.institution_id LEFT JOIN "user" ru ON ru.id=e.reviewed_by
       WHERE e.institution_id=$1 AND e.id=ANY($3::uuid[])
         AND EXISTS (SELECT 1 FROM skill_passport_item pi JOIN skill_passport p ON (p.institution_id,p.id)=(pi.institution_id,pi.passport_id)
           WHERE pi.institution_id=$1 AND pi.source='milestone' AND pi.source_id=e.id AND p.student_id=$2
           UNION ALL SELECT 1 FROM team_member tm WHERE (tm.institution_id,tm.team_id)=(e.institution_id,e.team_id) AND tm.student_id=$2)`,
    [institution, student, ids("milestone")]) : none,
    ids("result").length ? db.query<{ id: string; title: string; course: string; max_marks: number; marks: number; revision: number; institution: string; issued_on: string }>(
      `SELECT s.id,a.title,c.name AS course,a.max_marks,g.marks,g.revision,i.name AS institution,
         to_char(g.published_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS issued_on
       FROM submission s JOIN assignment a ON (a.institution_id,a.id)=(s.institution_id,s.assignment_id)
       JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
       JOIN institution i ON i.id=s.institution_id
       JOIN LATERAL (SELECT x.marks,x.revision,x.published_at FROM grade x WHERE (x.institution_id,x.submission_id)=(s.institution_id,s.id)
         AND x.published_at IS NOT NULL ORDER BY x.revision DESC LIMIT 1) g ON true
       WHERE s.institution_id=$1 AND s.student_id=$2 AND s.id=ANY($3::uuid[])`, [institution, student, ids("result")]) : none,
    ids("participation").length ? db.query<{ id: string; home: string; away: string; tournament: string; home_score: number | null; away_score: number | null; state: string; revision: number; institution: string; issued_on: string }>(
      `SELECT f.id,h.name AS home,a.name AS away,st.name AS tournament,f.home_score,f.away_score,f.state,f.revision,i.name AS institution,
         to_char(lower(f.slot) AT TIME ZONE i.timezone,'YYYY-MM-DD') AS issued_on
       FROM fixture_participant p JOIN sport_fixture f ON (f.institution_id,f.id)=(p.institution_id,p.fixture_id)
       JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id) JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
       JOIN sport_tournament st ON (st.institution_id,st.id)=(f.institution_id,f.tournament_id) JOIN institution i ON i.id=f.institution_id
       WHERE p.institution_id=$1 AND p.student_id=$2 AND p.fixture_id=ANY($3::uuid[])`, [institution, student, ids("participation")]) : none,
  ]);
  const found = new Map<string, Omit<Fact, "status" | "reason"> & { state: ItemStatus; why: string }>();
  for (const k of certs.rows) found.set(key("certificate", k.id), { title: `${kindLabel[k.kind]} certificate`, detail: "Issued by the college office",
    issuer: `${k.institution} office`, issued_on: k.issued_on, revision: 1, state: k.state === "issued" ? "valid" : "revoked",
    why: k.state === "issued" ? "" : "The college office revoked this certificate." });
  for (const m of milestones.rows) found.set(key("milestone", m.id), { title: `Project milestone: ${m.title}`, detail: `${m.team} · ${m.course}`,
    issuer: `${m.reviewer ?? "Course teacher"}, ${m.institution}`, issued_on: m.issued_on, revision: 1,
    state: !m.member ? "invalid" : m.review === "accepted" ? "valid" : "revoked",
    why: !m.member ? "The student is no longer on this project team." : m.review === "accepted" ? "" : "The reviewer no longer accepts this milestone." });
  for (const r of results.rows) found.set(key("result", r.id), { title: `Result: ${r.title}`, detail: `${r.marks}/${r.max_marks} · ${r.course}`,
    issuer: `${r.course}, ${r.institution}`, issued_on: r.issued_on, revision: r.revision, state: "valid", why: "" });
  for (const f of fixtures.rows) found.set(key("participation", f.id), { title: `Played: ${f.home} v ${f.away}`,
    detail: `${f.home_score ?? "–"}–${f.away_score ?? "–"} · ${f.tournament}`, issuer: `${f.tournament}, ${f.institution}`, issued_on: f.issued_on,
    revision: f.revision, state: f.state === "completed" ? "valid" : "invalid", why: f.state === "completed" ? "" : "This fixture is no longer recorded as played." });
  return new Map(wanted.map(w => {
    const fact = found.get(key(w.source, w.id));
    if (!fact) return [key(w.source, w.id), null] as const;
    const { state, why, ...rest } = fact;
    // A result or fixture that changed after it was shared is no longer the record the verifier was promised.
    const changed = state === "valid" && w.revision !== undefined && w.revision !== fact.revision;
    return [key(w.source, w.id), { ...rest, status: changed ? "invalid" : state,
      reason: changed ? "The record was changed after it was shared." : why } satisfies Fact] as const;
  }));
}

/** Records the student may put in a passport: their own verified records (the portfolio reader), still valid today. */
export async function passportCandidates(scope: Scope) {
  if (scope.role !== "student") return [];
  if (!(await db.query(activeStudent, [scope.institution, scope.account])).rowCount) return [];
  const candidates = await portfolioCandidates(scope);
  const live = await facts(scope.institution, scope.account, candidates.map(c => ({ source: c.source, id: c.source_id })));
  return candidates.flatMap(c => {
    const fact = live.get(key(c.source, c.source_id));
    return fact && fact.status === "valid" ? [{ value: key(c.source, c.source_id), source: c.source, ...fact }] : [];
  });
}

const itemRef = z.string().regex(/^(certificate|milestone|result|participation):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Choose records from the list.");
const issueInput = z.object({
  purpose: z.string().trim().min(1, "Say what the passport is for.").max(120),
  days: z.coerce.number().int().refine(days => (passportLimits.days as readonly number[]).includes(days), "Choose how long the link stays valid."),
  showName: z.boolean(),
  items: z.array(itemRef).min(1, "Choose at least one record.").max(passportLimits.items, `Choose at most ${passportLimits.items} records.`),
  request: z.uuid(),
}).strict();

export async function issuePassport(scope: Scope, raw: unknown) {
  const input = issueInput.parse(raw);
  if (scope.role !== "student") throw unavailable();
  const chosen = [...new Set(input.items.map(item => item.toLowerCase()))].map(item => {
    const [source, id] = item.split(":");
    return { source: source as PassportSource, id };
  });
  return transaction(async client => {
    if (!(await client.query(`${activeStudent} FOR SHARE`, [scope.institution, scope.account])).rowCount) throw unavailable();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`passport:${scope.institution}:${scope.account}`]);
    const { rows: [usage] } = await client.query<{ today: number; active: number; repeated: boolean }>(`SELECT
        count(*) FILTER (WHERE created_at > clock_timestamp()-interval '1 day')::int AS today,
        count(*) FILTER (WHERE revoked_at IS NULL AND expires_at > clock_timestamp())::int AS active,
        bool_or(request_id=$3) AS repeated
      FROM skill_passport WHERE institution_id=$1 AND student_id=$2`, [scope.institution, scope.account, input.request]);
    if (usage.repeated) throw new WorkflowError("This passport was already issued. Find it under Your passports.");
    if (usage.active >= passportLimits.active) throw new WorkflowError(`You already have ${passportLimits.active} active passports. Revoke one first.`);
    if (usage.today >= passportLimits.perDay) throw new WorkflowError("You have issued many passports today. Try again tomorrow.");
    const owned = new Set((await portfolioCandidates(scope)).map(c => key(c.source, c.source_id)));
    if (chosen.some(c => !owned.has(key(c.source, c.id)))) throw new WorkflowError("Only your own verified records can be shared.");
    const live = await facts(scope.institution, scope.account, chosen);
    const items = chosen.map(c => live.get(key(c.source, c.id)));
    if (items.some(item => !item || item.status !== "valid")) throw new WorkflowError("One of these records is no longer valid. Refresh and choose again.");
    const token = randomBytes(32).toString("base64url");
    const { rows: [saved] } = await client.query<{ id: string; expires_at: Date }>(`INSERT INTO skill_passport
        (institution_id,student_id,purpose,token_hash,request_id,show_name,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+make_interval(days => $7)) RETURNING id,expires_at`,
    [scope.institution, scope.account, input.purpose, fingerprint(token), input.request, input.showName, input.days]);
    for (const [index, c] of chosen.entries()) {
      const item = items[index]!;
      await client.query(`INSERT INTO skill_passport_item (institution_id,passport_id,position,source,source_id,source_revision,title,detail,issuer,issued_on)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [scope.institution, saved.id, index + 1, c.source, c.id, item.revision, item.title.slice(0, 300), item.detail.slice(0, 300), item.issuer.slice(0, 300), item.issued_on]);
    }
    await audit(client, scope, saved.id, "passport.issued", chosen.length);
    return { id: saved.id, token, expires_at: saved.expires_at };
  });
}

export async function revokePassport(scope: Scope, raw: unknown) {
  const { passport } = z.object({ passport: z.uuid() }).strict().parse(raw);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    if (!(await client.query(`${activeStudent} FOR SHARE`, [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [found] } = await client.query<{ revoked: boolean }>(`SELECT revoked_at IS NOT NULL AS revoked FROM skill_passport
      WHERE institution_id=$1 AND student_id=$2 AND id=$3 FOR UPDATE`, [scope.institution, scope.account, passport]);
    if (!found) throw unavailable();
    if (found.revoked) throw new WorkflowError("This passport is already revoked.");
    await client.query("UPDATE skill_passport SET revoked_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [scope.institution, passport]);
    await audit(client, scope, passport, "passport.revoked");
  });
}

export type PassportSummary = { id: string; purpose: string; state: "active" | "expired" | "revoked"; created_on: string; expires_on: string;
  show_name: boolean; checks: number; items: { title: string; detail: string; issuer: string; issued_on: string; status: ItemStatus }[] };

type ItemRow = { passport_id: string; source: PassportSource; source_id: string; source_revision: number; title: string; detail: string; issuer: string; issued_on: string };
async function withStatus(institution: string, student: string, rows: ItemRow[]) {
  const live = await facts(institution, student, rows.map(r => ({ source: r.source, id: r.source_id, revision: r.source_revision })));
  return rows.map(r => ({ ...r, status: (live.get(key(r.source, r.source_id))?.status ?? "invalid") as ItemStatus,
    reason: live.get(key(r.source, r.source_id))?.reason || (live.get(key(r.source, r.source_id)) ? "" : "The record is no longer available.") }));
}

/** The student's own passports, newest first, with each shared record's current status. */
export async function myPassports(scope: Scope): Promise<PassportSummary[]> {
  if (scope.role !== "student") return [];
  const { rows } = await db.query<Omit<PassportSummary, "items">>(`SELECT p.id,p.purpose,p.show_name,
      CASE WHEN p.revoked_at IS NOT NULL THEN 'revoked' WHEN p.expires_at <= clock_timestamp() THEN 'expired' ELSE 'active' END AS state,
      to_char(p.created_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS created_on,to_char(p.expires_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS expires_on,
      (SELECT count(*)::int FROM skill_passport_verification v WHERE (v.institution_id,v.passport_id)=(p.institution_id,p.id) AND v.outcome='shown') AS checks
    FROM skill_passport p JOIN institution i ON i.id=p.institution_id
    WHERE p.institution_id=$1 AND p.student_id=$2 AND EXISTS (${activeStudent})
    ORDER BY p.created_at DESC LIMIT 30`, [scope.institution, scope.account]);
  if (!rows.length) return [];
  const { rows: items } = await db.query<ItemRow>(`SELECT passport_id,source,source_id,source_revision,title,detail,issuer,
      to_char(issued_on,'DD Mon YYYY') AS issued_on FROM skill_passport_item WHERE institution_id=$1 AND passport_id=ANY($2::uuid[]) ORDER BY position`,
  [scope.institution, rows.map(r => r.id)]);
  const checked = await withStatus(scope.institution, scope.account, items);
  return rows.map(r => ({ ...r, items: checked.filter(i => i.passport_id === r.id).map(i => ({ title: i.title, detail: i.detail, issuer: i.issuer, issued_on: i.issued_on, status: i.status })) }));
}

export type PassportCheck =
  | { state: "missing" } | { state: "busy" }
  | { state: "revoked"; institution: string } | { state: "expired"; institution: string; expires_on: string }
  | { state: "active"; institution: string; holder: string; purpose: string; created_on: string; expires_on: string;
      items: { title: string; detail: string; issuer: string; issued_on: string; status: ItemStatus; reason: string }[] };

/** Public check by link token, with no session. Shows only the chosen records with issuer, date and current status. */
export async function verifyPassport(token: string): Promise<PassportCheck> {
  if (!tokenPattern.test(token)) return { state: "missing" };
  const { rows: [found] } = await db.query<{ institution_id: string; id: string; student_id: string; institution: string; holder: string; purpose: string;
    created_on: string; expires_on: string; revoked: boolean; expired: boolean; recent: number }>(`SELECT p.institution_id,p.id,p.student_id,i.name AS institution,
      CASE WHEN p.show_name THEN ${studentName("p.institution_id", "u.id", "u.name")} ELSE regexp_replace(${studentName("p.institution_id", "u.id", "u.name")},'(\\S)\\S*','\\1.','g') END AS holder,p.purpose,
      to_char(p.created_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS created_on,to_char(p.expires_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS expires_on,
      p.revoked_at IS NOT NULL AS revoked,p.expires_at <= clock_timestamp() AS expired,
      (SELECT count(*)::int FROM skill_passport_verification v WHERE (v.institution_id,v.passport_id)=(p.institution_id,p.id)
         AND v.verified_at > clock_timestamp()-interval '1 hour') AS recent
    FROM skill_passport p JOIN institution i ON i.id=p.institution_id JOIN "user" u ON u.id=p.student_id WHERE p.token_hash=$1`, [fingerprint(token)]);
  if (!found) return { state: "missing" };
  if (found.recent >= passportLimits.checksPerHour) return { state: "busy" };
  const record = (outcome: "shown" | "expired" | "revoked", valid = 0, invalid = 0) => db.query(`INSERT INTO skill_passport_verification
    (institution_id,passport_id,outcome,valid_items,invalid_items) VALUES ($1,$2,$3,$4,$5)`, [found.institution_id, found.id, outcome, valid, invalid]);
  if (found.revoked) { await record("revoked"); return { state: "revoked", institution: found.institution }; }
  if (found.expired) { await record("expired"); return { state: "expired", institution: found.institution, expires_on: found.expires_on }; }
  const { rows } = await db.query<ItemRow>(`SELECT passport_id,source,source_id,source_revision,title,detail,issuer,to_char(issued_on,'DD Mon YYYY') AS issued_on
    FROM skill_passport_item WHERE institution_id=$1 AND passport_id=$2 ORDER BY position`, [found.institution_id, found.id]);
  const items = (await withStatus(found.institution_id, found.student_id, rows))
    .map(i => ({ title: i.title, detail: i.detail, issuer: i.issuer, issued_on: i.issued_on, status: i.status, reason: i.reason }));
  const valid = items.filter(i => i.status === "valid").length;
  await record("shown", valid, items.length - valid);
  return { state: "active", institution: found.institution, holder: found.holder, purpose: found.purpose, created_on: found.created_on, expires_on: found.expires_on, items };
}

// Aggregate readers for the INV-012 measurement. Counts only, for the office and the principal.
const leader = "EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL AND m.role IN ('admin','principal'))";

export async function passportActivity(scope: Scope, since: Date) {
  const args = [scope.institution, scope.account, scope.role, since];
  const { rows: [totals] } = await db.query<{ allowed: boolean; passports: number; students: number; revoked: number; items: number }>(`SELECT ${leader} AS allowed,
      count(*)::int AS passports,count(DISTINCT p.student_id)::int AS students,count(p.revoked_at)::int AS revoked,
      coalesce(sum((SELECT count(*) FROM skill_passport_item x WHERE (x.institution_id,x.passport_id)=(p.institution_id,p.id))),0)::int AS items
    FROM skill_passport p WHERE p.institution_id=$1 AND p.created_at >= $4`, args);
  if (!totals.allowed) return null;
  const { rows: [checks] } = await db.query<{ shown: number; closed: number; leaked: number }>(`SELECT
      count(*) FILTER (WHERE v.outcome='shown')::int AS shown,count(*) FILTER (WHERE v.outcome<>'shown')::int AS closed,
      count(*) FILTER (WHERE v.outcome<>'shown' AND v.valid_items+v.invalid_items>0)::int AS leaked
    FROM skill_passport_verification v WHERE v.institution_id=$1 AND v.verified_at >= $4 AND ${leader}`, args);
  const { rows: items } = await db.query<ItemRow & { student_id: string }>(`SELECT x.passport_id,x.source,x.source_id,x.source_revision,x.title,x.detail,x.issuer,
      x.issued_on::text,p.student_id FROM skill_passport p JOIN skill_passport_item x ON (x.institution_id,x.passport_id)=(p.institution_id,p.id)
    WHERE p.institution_id=$1 AND p.created_at >= $4 AND ${leader} ORDER BY p.created_at DESC LIMIT 2000`, args);
  let invalidated = 0;
  for (const student of new Set(items.map(i => i.student_id))) {
    invalidated += (await withStatus(scope.institution, student, items.filter(i => i.student_id === student))).filter(i => i.status !== "valid").length;
  }
  return { ...totals, verifications: checks.shown, closedChecks: checks.closed, closedWithRecords: checks.leaked, invalidated };
}

/** Today's route: letter or certificate requests sent to the office (service requests and letter cases), and how long they took. */
export async function officeProofRequests(scope: Scope, since: Date) {
  const { rows: [row] } = await db.query<{ allowed: boolean; requests: number; cases: number; certificates: number; median_days: number | null; closed: number }>(`
    WITH asked AS (
      SELECT created_at,closed_at,status IN ('resolved') AS done FROM service_request
        WHERE institution_id=$1 AND created_at >= $4 AND description ~* '\\m(letter|certificate|bonafide|transcript|testimonial)'
      UNION ALL SELECT created_at,closed_at,state='resolved' FROM case_record WHERE institution_id=$1 AND kind='letter' AND created_at >= $4)
    SELECT ${leader} AS allowed,
      (SELECT count(*)::int FROM service_request WHERE institution_id=$1 AND created_at >= $4 AND description ~* '\\m(letter|certificate|bonafide|transcript|testimonial)') AS requests,
      (SELECT count(*)::int FROM case_record WHERE institution_id=$1 AND kind='letter' AND created_at >= $4) AS cases,
      (SELECT count(*)::int FROM certificate WHERE institution_id=$1 AND issued_at >= $4) AS certificates,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM closed_at-created_at)/86400) FROM asked WHERE done)::float8 AS median_days,
      (SELECT count(*)::int FROM asked WHERE done) AS closed`, [scope.institution, scope.account, scope.role, since]);
  if (!row.allowed) return null;
  return { requests: row.requests + row.cases, serviceRequests: row.requests, letterCases: row.cases, certificates: row.certificates,
    medianDays: row.median_days === null ? null : Math.round(row.median_days * 10) / 10, closed: row.closed };
}
