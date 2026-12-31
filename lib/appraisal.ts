import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { recordOpened, type Reader } from "./record-access";
import type { Scope } from "./scope";
import { academicYearOf, teachingYear, type YearFact } from "./teaching-year";
import { onlyFor, stale } from "./workflow-error";

// A teacher's yearly appraisal (/appraisal): one page for each teacher and academic year. The numbers come from the records (lib/teaching-year.ts), the rest
// is the teacher's own words. The teacher sends it, the head of a department they teach in approves it or sends it back, then the principal does.
//
// It is off for every college until its principal turns it on, and while it is off nothing can be read or written. It may be used when people decide about a
// teacher, so only three people ever see one: the teacher, the head of a department they teach in, and the principal, and those two only once it is sent. The
// app's admin role is refused everywhere here, and the office's logs leave it out (lib/reporting.ts, lib/record-access.ts). There is no score and no order
// of teachers: such rules belong to the college. The table is called teacher_year because the office reads table names in one refusal (db/…_185_erasure.sql).

export type State = "draft" | "sent" | "with_principal" | "accepted";
export const targetKinds = { papers: "Papers", courses: "Courses", hours: "Development hours", projects: "Projects", other: "Other" } as const;
export type TargetKind = keyof typeof targetKinds;
/** The number College OS holds for a kind of target, where there is one that means the same. */
export const kindFact: Partial<Record<TargetKind, YearFact["key"]>> = { papers: "papers", hours: "fdp_attended", projects: "projects" };
/** `year` is the academic year it should be done by; `from` the earlier target it carries on. */
export type Target = { id: string; kind: TargetKind; title: string; number: number; year: number; from?: string };
export type Past = Target & { done: number | null; note: string };
export type Words = { teaching: string; research: string; service: string };
export type Notes = Record<string, { text: string; wrong: boolean }>;
export const MAX_TARGETS = 12;

type Querier = Pick<PoolClient, "query">;
export type YearReader = typeof teachingYear;
type Kept = { facts: YearFact[]; past: Past[] };
type Row = { id: string; teacher_id: string; year: number; state: State; revision: number; words: Partial<Words>; notes: Notes; targets: Target[]; results: Record<string, { done: number | null; note: string }>;
  kept: Kept | null; as_on: string | null; sent_at: Date | null; head_by: string | null; head_at: Date | null; principal_by: string | null; principal_at: Date | null; returned_by: string | null; returned_at: Date | null; comment: string | null };
const columns = `id,teacher_id,year,state,revision,words,notes,targets,results,kept,as_on::text,sent_at,head_by,head_at,principal_by,principal_at,returned_by,returned_at,comment`;

// ---- Who ----

const readers: Scope["role"][] = ["faculty", "hod", "principal"];
/** SQL, $1 the college: `head` is the head of a department in which `teacher` teaches now. */
const headOf = (teacher: string, head: string) => `EXISTS (SELECT 1 FROM membership yh JOIN course yc ON (yc.institution_id,yc.department_id)=(yh.institution_id,yh.department_id)
  JOIN offering yo ON (yo.institution_id,yo.course_id)=(yc.institution_id,yc.id) JOIN roster yr ON (yr.institution_id,yr.offering_id)=(yo.institution_id,yo.id)
  JOIN membership yt ON (yt.institution_id,yt.account_id,yt.role)=(yr.institution_id,yr.account_id,yr.role) AND yt.ended_at IS NULL
  WHERE yh.institution_id=$1 AND yh.account_id=${head} AND yh.role='hod' AND yh.ended_at IS NULL AND yr.account_id=${teacher} AND yr.role='faculty' AND yr.ended_at IS NULL)`;

const isMember = async (on: Querier, scope: Scope, lock = "") => readers.includes(scope.role)
  && !!(await on.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL ${lock}`, [scope.institution, scope.account, scope.role])).rowCount;

export type Switch = { on: boolean; revision: number; changedAt: Date | null; by: string | null };
/** Whether this college has started it. Null for everybody who has no part in it, the office included. */
export async function appraisalSwitch(scope: Scope): Promise<Switch | null> {
  if (!await isMember(db, scope)) return null;
  const { rows: [row] } = await db.query<{ is_on: boolean; revision: number; changed_at: Date; name: string }>(`SELECT s.is_on,s.revision,s.changed_at,u.name FROM teacher_year_setting s
    JOIN "user" u ON u.id=s.changed_by WHERE s.institution_id=$1`, [scope.institution]);
  return row ? { on: row.is_on, revision: row.revision, changedAt: row.changed_at, by: row.name } : { on: false, revision: 0, changedAt: null, by: null };
}
const isOn = async (scope: Scope) => !!(await appraisalSwitch(scope))?.on;
export const OFF = "Your college has not started appraisals in College OS.";

/** Every write begins here: the person still has the role, and the college still has it on. Both stay so until the write is done. */
async function begin(client: PoolClient, scope: Scope) {
  if (!await isMember(client, scope, "FOR SHARE")) throw stale();
  const { rows: [s] } = await client.query<{ is_on: boolean }>("SELECT is_on FROM teacher_year_setting WHERE institution_id=$1 FOR SHARE", [scope.institution]);
  if (!s?.is_on) throw new WorkflowError(OFF);
}

/** The principal starts or stops it for the college. Stopping deletes nothing. */
export async function switchAppraisal(scope: Scope, raw: unknown) {
  if (scope.role !== "principal") throw onlyFor("principal");
  const v = z.object({ on: z.boolean(), revision: z.number().int().min(0) }).parse(raw);
  await transaction(async client => {
    if (!await isMember(client, scope, "FOR SHARE")) throw stale();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`appraisal-switch:${scope.institution}`]);
    const { rows: [now] } = await client.query<{ is_on: boolean; revision: number }>("SELECT is_on,revision FROM teacher_year_setting WHERE institution_id=$1", [scope.institution]);
    if ((now?.is_on ?? false) === v.on) return;  // a second press, or somebody else already did it
    if ((now?.revision ?? 0) !== v.revision) throw stale();
    await client.query(`INSERT INTO teacher_year_setting (institution_id,is_on,changed_by) VALUES ($1,$2,$3)
      ON CONFLICT (institution_id) DO UPDATE SET is_on=EXCLUDED.is_on,changed_by=EXCLUDED.changed_by,changed_at=clock_timestamp(),revision=teacher_year_setting.revision+1`, [scope.institution, v.on, scope.account]);
    await audit(client, scope, scope.institution, v.on ? "appraisal.switched_on" : "appraisal.switched_off");
  });
}

// ---- Years ----

export type Years = { today: string; current: number };
/** The academic year of today in the college's own time. */
export async function academicYears(institution: string, on: Querier = db): Promise<Years> {
  const { rows: [d] } = await on.query<{ today: string }>("SELECT (clock_timestamp() AT TIME ZONE timezone)::date::text AS today FROM institution WHERE id=$1", [institution]);
  return { today: d.today, current: academicYearOf(d.today) };
}
/** The day the numbers stand for: today, or 31 May when the year is over. */
export const asOn = (year: number, today: string) => { const end = `${year + 1}-05-31`; return today < end ? today : end; };
/** A year is written while it runs and during the one after it. */
export const canWrite = (year: number, years: Years) => year === years.current || year === years.current - 1;
/** From June to September the year that just ended is the one people write. */
export const usualYear = (years: Years) => Number(years.today.slice(5, 7)) >= 6 && Number(years.today.slice(5, 7)) <= 9 ? years.current - 1 : years.current;

// ---- The teacher's own page ----

/** What the numbers on the page were, so that sending keeps exactly those. */
export const factsMark = (facts: YearFact[]) => createHash("sha256").update(JSON.stringify(facts.map(f => [f.key, f.value, f.count]))).digest("hex").slice(0, 16);

/** The targets set earlier: those due by the end of this year, and those still ahead. */
async function earlier(on: Querier, institution: string, teacher: string, year: number) {
  const { rows: [last] } = await on.query<{ year: number; targets: Target[] }>("SELECT year,targets FROM teacher_year WHERE institution_id=$1 AND teacher_id=$2 AND year BETWEEN $3::int-2 AND $3::int-1 ORDER BY year DESC LIMIT 1",
    [institution, teacher, year]);
  return { due: (last?.targets ?? []).filter(t => t.year > last!.year && t.year <= year), ahead: (last?.targets ?? []).filter(t => t.year > year) };
}
const withResults = (due: Target[], results: Row["results"]): Past[] => due.map(t => ({ ...t, done: results[t.id]?.done ?? null, note: results[t.id]?.note ?? "" }));

export type Appraisal = { id: string | null; teacher: string; teacherId: string; departments: string; year: number; state: State; revision: number; words: Words; notes: Notes; targets: Target[]; past: Past[]; facts: YearFact[];
  asOn: string; sentAt: Date | null; head: { name: string; at: Date } | null; principal: { name: string; at: Date } | null; returned: { name: string; at: Date; comment: string } | null;
  /** The teacher's: they may take it back; and who reads it now. */ canTakeBack: boolean; withWhom: string[]; /** Where sending takes it. */ goesTo: "head" | "principal" };

const departmentsOf = (teacher: string) => `(SELECT string_agg(DISTINCT yd.name,', ' ORDER BY yd.name) FROM roster yr JOIN offering yo ON (yo.institution_id,yo.id)=(yr.institution_id,yr.offering_id) JOIN course yc ON (yc.institution_id,yc.id)=(yo.institution_id,yo.course_id)
  JOIN department yd ON (yd.institution_id,yd.id)=(yc.institution_id,yc.department_id) WHERE yr.institution_id=$1 AND yr.account_id=${teacher} AND yr.role='faculty' AND yr.ended_at IS NULL)`;

async function shown(institution: string, teacher: string, row: Row | null, year: number, rest: { facts: YearFact[]; past: Past[]; targets: Target[]; asOn: string }): Promise<Appraisal> {
  const { rows: [p] } = await db.query<{ teacher: string; departments: string | null; head: string | null; principal: string | null; returned: string | null; heads: string[]; principals: string[]; leads: boolean }>(`SELECT
      EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL) AS leads,
      (SELECT name FROM "user" WHERE id=$2) AS teacher,${departmentsOf("$2")} AS departments,(SELECT name FROM "user" WHERE id=$3) AS head,(SELECT name FROM "user" WHERE id=$4) AS principal,(SELECT name FROM "user" WHERE id=$5) AS returned,
      ARRAY(SELECT DISTINCT u.name FROM membership m JOIN "user" u ON u.id=m.account_id WHERE m.institution_id=$1 AND m.role='hod' AND m.ended_at IS NULL AND m.account_id<>$2 AND ${headOf("$2", "m.account_id")} ORDER BY 1) AS heads,
      ARRAY(SELECT DISTINCT u.name FROM membership m JOIN "user" u ON u.id=m.account_id WHERE m.institution_id=$1 AND m.role='principal' AND m.ended_at IS NULL AND m.account_id<>$2 ORDER BY 1) AS principals`,
  [institution, teacher, row?.head_by ?? null, row?.principal_by ?? null, row?.returned_by ?? null]);
  const state = row?.state ?? "draft";
  return { id: row?.id ?? null, teacher: p.teacher, teacherId: teacher, departments: p.departments ?? "", year, state, revision: row?.revision ?? 0,
    words: { teaching: "", research: "", service: "", ...row?.words }, notes: row?.notes ?? {}, targets: rest.targets, past: rest.past, facts: rest.facts, asOn: rest.asOn, sentAt: row?.sent_at ?? null,
    head: row?.head_at ? { name: p.head ?? "", at: row.head_at } : null, principal: row?.principal_at ? { name: p.principal ?? "", at: row.principal_at } : null,
    returned: row?.returned_at ? { name: p.returned ?? "", at: row.returned_at, comment: row.comment ?? "" } : null,
    canTakeBack: state === "sent" || state === "with_principal" && !row!.head_by, withWhom: state === "sent" ? p.heads : state === "with_principal" ? p.principals : [],
    goesTo: p.leads || !p.heads.length ? "principal" : "head" };
}
const asKept = (institution: string, row: Row) => shown(institution, row.teacher_id, row, row.year, { ...row.kept!, targets: row.targets, asOn: row.as_on! });

/** The teacher's page for one year, begun or not. */
export async function myAppraisal(scope: Scope, year: number, read: YearReader = teachingYear): Promise<Appraisal | null> {
  if (scope.role !== "faculty" || !await isOn(scope)) return null;
  const years = await academicYears(scope.institution);
  const { rows: [row = null] } = await db.query<Row>(`SELECT ${columns} FROM teacher_year WHERE institution_id=$1 AND teacher_id=$2 AND year=$3`, [scope.institution, scope.account, year]);
  if (row && row.state !== "draft") return asKept(scope.institution, row);
  if (!row && !canWrite(year, years)) return null;
  const [known, before] = await Promise.all([read(scope, scope.account, year), earlier(db, scope.institution, scope.account, year)]);
  return shown(scope.institution, scope.account, row, year, { facts: known?.facts ?? [], past: withResults(before.due, row?.results ?? {}), targets: row?.targets ?? before.ahead, asOn: asOn(year, years.today) });
}
/** The years this teacher has written, newest first. */
export async function myYears(scope: Scope): Promise<number[]> {
  if (scope.role !== "faculty" || !await isOn(scope)) return [];
  return (await db.query<{ year: number }>("SELECT year FROM teacher_year WHERE institution_id=$1 AND teacher_id=$2 ORDER BY year DESC", [scope.institution, scope.account])).rows.map(r => r.year);
}
/** Who opened this teacher's appraisals, newest first. */
export async function whoOpenedAppraisal(scope: Scope): Promise<{ name: string; at: Date }[]> {
  if (scope.role !== "faculty" || !await isOn(scope)) return [];
  return (await db.query<{ name: string; at: Date }>(`SELECT u.name,a.opened_at AS at FROM record_access a JOIN "user" u ON u.id=a.reader_id WHERE a.institution_id=$1 AND a.subject_id=$2 AND a.what='appraisal'
    ORDER BY a.opened_at DESC,a.id DESC LIMIT 10`, [scope.institution, scope.account])).rows;
}

const words = z.string().trim().max(1500, "Use at most 1,500 letters.").default("");
const saveInput = z.object({
  year: z.number().int(), revision: z.number().int().min(0), send: z.boolean(), seen: z.string().max(64).default(""),
  words: z.object({ teaching: words, research: words, service: words }),
  notes: z.record(z.string().max(40), z.object({ text: z.string().trim().max(300, "Use at most 300 letters."), wrong: z.boolean() })
    .refine(n => !n.wrong || n.text, { message: "Say why this number is wrong.", path: ["text"] })),
  results: z.record(z.uuid(), z.object({ done: z.number("Enter a number.").int("Use a whole number.").min(0, "Use 0 or more.").max(10000, "Use a smaller number.").nullable(), note: z.string().trim().max(300, "Use at most 300 letters.") })),
  targets: z.array(z.object({ id: z.uuid(), kind: z.enum(Object.keys(targetKinds) as [TargetKind], "Choose the kind."), title: z.string().trim().min(1, "Name the target.").max(160, "Use at most 160 letters."),
    number: z.number("Enter how many.").int("Use a whole number.").min(1, "Use 1 or more.").max(1000, "Use a smaller number."), year: z.number().int(), from: z.uuid().optional() })).max(MAX_TARGETS, `Keep at most ${MAX_TARGETS} targets.`),
}).superRefine((v, issues) => {
  v.targets.forEach((t, n) => { if (t.year !== v.year + 1 && t.year !== v.year + 2) issues.addIssue({ code: "custom", path: ["targets", n, "year"], message: "Choose one of the next two years." }); });
  if (new Set(v.targets.map(t => t.id)).size !== v.targets.length) issues.addIssue({ code: "custom", path: ["targets"], message: "Refresh the page and try again." });
  if (v.send && !v.words.teaching) issues.addIssue({ code: "custom", path: ["words", "teaching"], message: "Write a few words about your teaching before you send it." });
});
export type Saved = "saved" | "sent" | "sent_principal";

/** The teacher saves the page, and with `send` also sends it: to the head of a department they teach in, or straight to the principal when they are a head
 * themselves or have none. The numbers they saw are kept with it. */
export async function saveAppraisal(scope: Scope, raw: unknown, read: YearReader = teachingYear): Promise<Saved> {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const v = saveInput.parse(raw);
  if (!await isOn(scope)) throw new WorkflowError(OFF);
  // Read before the row is locked: it is many reads, and what counts is that these are the numbers the teacher saw.
  const facts = v.send ? (await read(scope, scope.account, v.year))?.facts ?? [] : [];
  return transaction(async client => {
    await begin(client, scope);
    const years = await academicYears(scope.institution, client);
    // Two first saves at once make one row; the second waits here and then finds it.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`appraisal:${scope.institution}:${scope.account}`]);
    const { rows: [row] } = await client.query<Row>(`SELECT ${columns} FROM teacher_year WHERE institution_id=$1 AND teacher_id=$2 AND year=$3 FOR UPDATE`, [scope.institution, scope.account, v.year]);
    if (!row && !canWrite(v.year, years)) throw new WorkflowError("This year can no longer be started.");
    const { due } = await earlier(client, scope.institution, scope.account, v.year);
    const known = new Set(due.map(t => t.id));
    const notes = Object.fromEntries(Object.entries(v.notes).filter(([, n]) => n.text));
    const results = Object.fromEntries(Object.entries(v.results).filter(([id, r]) => known.has(id) && (r.done !== null || r.note)));
    const targets = v.targets.map(t => ({ ...t, from: t.from && known.has(t.from) ? t.from : undefined }));
    const content = [JSON.stringify(v.words), JSON.stringify(notes), JSON.stringify(targets), JSON.stringify(results)];
    if (row) {
      // The same press arriving twice: it stands, and nothing is written again.
      const { rows: [{ same }] } = await client.query<{ same: boolean }>("SELECT words=$3::jsonb AND notes=$4::jsonb AND targets=$5::jsonb AND results=$6::jsonb AS same FROM teacher_year WHERE institution_id=$1 AND id=$2",
        [scope.institution, row.id, ...content]);
      const now: Saved | null = row.state === "draft" ? "saved" : row.state === "sent" ? "sent" : row.state === "with_principal" && !row.head_by ? "sent_principal" : null;
      if (same && row.revision === v.revision + 1 && v.send === (row.state !== "draft") && now) return now;
      if (row.state !== "draft") throw new WorkflowError("This was already sent. Take it back first if you want to change it.");
    }
    if ((row?.revision ?? 0) !== v.revision) throw new WorkflowError("This page was changed in another window. Refresh to see it before you save again.");
    const { rows: [saved] } = row
      ? await client.query<{ id: string; revision: number }>(`UPDATE teacher_year SET words=$3,notes=$4,targets=$5,results=$6,revision=revision+1,updated_at=clock_timestamp() WHERE institution_id=$1 AND id=$2 RETURNING id,revision`, [scope.institution, row.id, ...content])
      : await client.query<{ id: string; revision: number }>(`INSERT INTO teacher_year (institution_id,teacher_id,year,words,notes,targets,results) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,revision`, [scope.institution, scope.account, v.year, ...content]);
    if (!v.send) { await audit(client, scope, saved.id, "appraisal.saved", saved.revision); return "saved"; }

    if (v.seen !== factsMark(facts)) throw new WorkflowError("Some of the numbers changed since you opened this page. Copy anything you just typed, refresh, look at them and send it again.");
    const { rows: [to] } = await client.query<{ head: boolean; principal: boolean; only_principal: boolean }>(`SELECT
        EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id<>$2 AND role='principal' AND ended_at IS NULL) AS only_principal,
        NOT EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL)
          AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.role='hod' AND m.ended_at IS NULL AND m.account_id<>$2 AND ${headOf("$2", "m.account_id")}) AS head,
        EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id<>$2 AND role='principal' AND ended_at IS NULL) AS principal`, [scope.institution, scope.account]);
    // The principal who teaches cannot accept their own, so a head's approval would leave it with nobody.
    if (to.only_principal) throw new WorkflowError("You are the only principal, so nobody could accept it. Ask the office to add another reader first.");
    if (!to.head && !to.principal) throw new WorkflowError("There is nobody else at the college who can read it yet. Ask the office to add the principal.");
    // A project may be shared with its department only, and the principal reads this too: its title stays out, the number stays.
    const kept: Kept = { facts: facts.map(f => ({ ...f, href: null, items: f.key === "projects" ? [] : f.items.slice(0, 200) })), past: withResults(due, results) };
    await client.query("UPDATE teacher_year SET state=$3,kept=$4,as_on=$5,sent_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",
      [scope.institution, saved.id, to.head ? "sent" : "with_principal", JSON.stringify(kept), asOn(v.year, years.today)]);
    // This line also tells the people who read it (lib/waiting.ts).
    await audit(client, scope, saved.id, to.head ? "appraisal.sent" : "appraisal.sent_principal", saved.revision);
    return to.head ? "sent" : "sent_principal";
  });
}

const again = "state='draft',revision=revision+1,kept=NULL,as_on=NULL,sent_at=NULL,head_by=NULL,head_at=NULL,updated_at=clock_timestamp()";
const stepInput = z.object({ appraisal: z.uuid(), revision: z.number().int().min(1) });
/** The teacher takes it back, until the head has read it (or the principal, when it went straight there). */
export async function takeBackAppraisal(scope: Scope, raw: unknown): Promise<number> {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const v = stepInput.parse(raw);
  return transaction(async client => {
    await begin(client, scope);
    const { rows: [row] } = await client.query<Row>(`SELECT ${columns} FROM teacher_year WHERE institution_id=$1 AND id=$2 AND teacher_id=$3 FOR UPDATE`, [scope.institution, v.appraisal, scope.account]);
    if (!row) throw stale();
    if (row.state === "draft" && row.revision === v.revision + 1 && !row.returned_at) return row.year;
    if (row.state === "accepted" || row.head_by) throw new WorkflowError("It has already been approved, so it cannot be taken back. Ask for it to be sent back to you.");
    if (row.state === "draft" || row.revision !== v.revision) throw stale();
    await client.query(`UPDATE teacher_year SET ${again} WHERE institution_id=$1 AND id=$2`, [scope.institution, row.id]);
    await audit(client, scope, row.id, "appraisal.taken_back", row.revision + 1);
    return row.year;
  });
}

// ---- The head and the principal ----

const alerts = { with_principal: "Your head of department approved your appraisal. It is with the principal now.", accepted: "The principal accepted your appraisal.", draft: "Your appraisal was sent back with a comment." };
const decideInput = stepInput.extend({ decision: z.enum(["approve", "return"]), comment: z.string().trim().max(1000, "Use at most 1,000 letters.").default("") })
  .refine(v => v.decision === "approve" || v.comment, { message: "Say what should change. The teacher reads this.", path: ["comment"] });
/** The head approves it and it goes to the principal; the principal accepts it and it is closed; either may send it back to the teacher with a comment. */
export async function decideAppraisal(scope: Scope, raw: unknown): Promise<{ state: State; year: number }> {
  if (scope.role !== "hod" && scope.role !== "principal") throw onlyFor("hod", "principal");
  const v = decideInput.parse(raw);
  return transaction(async client => {
    await begin(client, scope);
    const { rows: [row] } = await client.query<Row>(`SELECT ${columns} FROM teacher_year WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, v.appraisal]);
    if (!row) throw stale();
    if (row.teacher_id === scope.account) throw new WorkflowError("Nobody signs their own appraisal.");
    if (scope.role === "hod" && !(await client.query<{ ok: boolean }>(`SELECT ${headOf("$2", "$3")} AS ok`, [scope.institution, row.teacher_id, scope.account])).rows[0].ok) throw stale();
    const mine = scope.role === "hod" ? "sent" : "with_principal", next: State = v.decision === "return" ? "draft" : scope.role === "hod" ? "with_principal" : "accepted";
    // The same press arriving twice.
    const by = v.decision === "return" ? row.returned_by : scope.role === "hod" ? row.head_by : row.principal_by;
    if (row.state === next && row.revision === v.revision + 1 && by === scope.account) return { state: next, year: row.year };
    // With no head left who could read it (the teacher or the head has gone), the principal answers in the head's place.
    const alone = row.state === "sent" && scope.role === "principal" && !(await client.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.role='hod' AND m.ended_at IS NULL AND m.account_id<>$2 AND ${headOf("$2", "m.account_id")}) AS ok`,
      [scope.institution, row.teacher_id])).rows[0].ok;
    if (row.state === "sent" && scope.role === "principal" && !alone) throw new WorkflowError("The head of department reads it first.");
    if (!alone && row.state !== mine || row.revision !== v.revision) throw new WorkflowError("This was changed or already decided. Refresh to see where it stands.");
    if (next === "draft") await client.query(`UPDATE teacher_year SET ${again},returned_by=$3,returned_at=clock_timestamp(),comment=$4 WHERE institution_id=$1 AND id=$2`, [scope.institution, row.id, scope.account, v.comment]);
    else await client.query(`UPDATE teacher_year SET state=$3,revision=revision+1,updated_at=clock_timestamp(),${scope.role === "hod" ? "head_by=$4,head_at" : "principal_by=$4,principal_at"}=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
      [scope.institution, row.id, next, scope.account]);
    const action = next === "draft" ? "appraisal.returned" : next === "accepted" ? "appraisal.accepted" : "appraisal.approved";
    await audit(client, scope, row.id, action, row.revision + 1, row.teacher_id);
    await client.query(`INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
      SELECT $1,$2,max(e.id),'appraisal',$3::uuid,$5 FROM audit_event e WHERE e.institution_id=$1 AND e.entity_id=$3::uuid AND e.action=$4`, [scope.institution, row.teacher_id, row.id, action, alerts[next as keyof typeof alerts]]);
    return { state: next, year: row.year };
  });
}

/** One sent appraisal, for the people who may read it: its teacher, the head of a department they teach in, the principal. Opening somebody else's is
 * written down first. A draft is only the teacher's. */
export async function openAppraisal(scope: Scope, id: unknown): Promise<Appraisal | null> {
  if (!z.uuid().safeParse(id).success || !await isOn(scope)) return null;
  const { rows: [row] } = await db.query<Row>(`SELECT ${columns} FROM teacher_year t WHERE t.institution_id=$1 AND t.id=$2 AND t.state<>'draft'
    AND CASE $4 WHEN 'faculty' THEN t.teacher_id=$3 WHEN 'hod' THEN t.teacher_id<>$3 AND ${headOf("t.teacher_id", "$3")} WHEN 'principal' THEN t.teacher_id<>$3 ELSE false END`, [scope.institution, id, scope.account, scope.role]);
  if (!row) return null;
  await recordOpened(scope as Reader, "appraisal", [row.teacher_id]);
  return asKept(scope.institution, row);
}
/** The year of one of the teacher's own, whatever its step: where an alert opens. */
export async function yearOf(scope: Scope, id: unknown): Promise<number | null> {
  if (scope.role !== "faculty" || !z.uuid().safeParse(id).success) return null;
  return (await db.query<{ year: number }>("SELECT year FROM teacher_year WHERE institution_id=$1 AND id=$2 AND teacher_id=$3", [scope.institution, id, scope.account])).rows[0]?.year ?? null;
}

export type Step = "none" | "returned" | Exclude<State, "draft">;
export type Listed = { id: string | null; teacherId: string; teacher: string; departments: string; step: Step; at: Date | null; targets: Past[] };
/** Head: the teachers of their departments. Principal: every teacher. Each with the step it is at and the targets that were due that year against what was
 * done, from what was sent. What a teacher is still writing is not shown, only that nothing was sent yet. By name, never in another order. */
export async function appraisalList(scope: Scope, year: number): Promise<Listed[] | null> {
  if (scope.role !== "hod" && scope.role !== "principal" || !await isOn(scope)) return null;
  const { rows } = await db.query<{ id: string | null; teacher_id: string; teacher: string; departments: string | null; state: State | null; returned: boolean; at: Date | null; past: Past[] | null; last_year: number | null; last_targets: Target[] | null }>(`
    SELECT CASE WHEN t.state<>'draft' THEN t.id END AS id,p.account_id AS teacher_id,u.name AS teacher,${departmentsOf("p.account_id")} AS departments,t.state,t.returned_at IS NOT NULL AS returned,
      CASE WHEN t.state='draft' THEN t.returned_at ELSE coalesce(t.principal_at,t.head_at,t.sent_at) END AS at,t.kept->'past' AS past,l.year AS last_year,l.targets AS last_targets
    FROM (SELECT m.account_id FROM membership m WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL
      UNION SELECT x.teacher_id FROM teacher_year x WHERE x.institution_id=$1 AND x.year=$2 AND x.state<>'draft') p JOIN "user" u ON u.id=p.account_id
    LEFT JOIN teacher_year t ON t.institution_id=$1 AND t.teacher_id=p.account_id AND t.year=$2
    LEFT JOIN LATERAL (SELECT y.year,y.targets FROM teacher_year y WHERE y.institution_id=$1 AND y.teacher_id=p.account_id AND y.year BETWEEN $2::int-2 AND $2::int-1 AND y.state<>'draft' ORDER BY y.year DESC LIMIT 1) l ON true
    WHERE p.account_id<>$3 AND ($4='principal' OR ${headOf("p.account_id", "$3")}) ORDER BY u.name,p.account_id LIMIT 1000`, [scope.institution, year, scope.account, scope.role]);
  return rows.map(r => ({ id: r.id, teacherId: r.teacher_id, teacher: r.teacher, departments: r.departments ?? "", step: !r.state || r.state === "draft" ? r.returned ? "returned" : "none" : r.state, at: r.at,
    targets: r.past ?? withResults((r.last_targets ?? []).filter(t => t.year > r.last_year! && t.year <= year), {}) }));
}
/** A head who also teaches writes their own as a teacher. */
export const alsoTeaches = async (scope: Scope) => scope.role !== "faculty" && isMember(db, { ...scope, role: "faculty" });
