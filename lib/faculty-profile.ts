import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { parseIdentifier } from "./publications";
import type { Scope } from "./scope";
import { once } from "./send-once";
import { readsTeacher, teacherDepartments } from "./teaching-year";
import { onlyFor, stale } from "./workflow-error";

// A teacher's own profile: what the college cannot work out by itself, typed once and used for appraisals and accreditation. Only the teacher
// writes it. The teacher, the head of a department they teach in or chose here, and the principal read it (readsTeacher); the office does not.

export const workKinds = { journal: "Journal paper", conference: "Conference paper", book: "Book or chapter", patent: "Patent", consultancy: "Consultancy",
  online_course: "Online course done", bridge_course: "Bridge course given", teaching_method: "New teaching method" } as const;
export type WorkKind = keyof typeof workKinds;
export type WorkItem = { id: string; kind: WorkKind; title: string; place: string | null; year: number; month: number | null; link: string | null; revision: number };
export type ProfileDetails = { designation: string | null; department_id: string | null; specialisation: string | null; highest_qualification: string | null;
  further_qualifications: string | null; joined_on: string | null; orcid: string | null; revision: number };
export type TeacherProfile = { teacher: string; name: string; /** The reader is this teacher and may change it. */ mine: boolean; /** Today, by the college's clock. */ today: string;
  details: ProfileDetails; department: string | null; /** Where they teach now, or chose. */ departments: string[]; work: WorkItem[];
  /** For the form: every department of the college, and what the teacher wrote when they joined, offered until they save their own. */
  choices: { id: string; name: string }[]; joined_as: string | null };

/** An ORCID iD as 0000-0000-0000-000X, from the number or its orcid.org address; null when its check digit (ISO 7064 MOD 11-2) does not fit. */
export function readOrcid(raw: string): string | null {
  const digits = raw.trim().replace(/^https?:\/\/(www\.)?orcid\.org\//i, "").replace(/\/$/, "").replace(/[\s-]/g, "").toUpperCase();
  if (!/^\d{15}[\dX]$/.test(digits)) return null;
  const total = [...digits.slice(0, 15)].reduce((sum, digit) => (sum + Number(digit)) * 2, 0), check = (12 - total % 11) % 11;
  return digits[15] === (check === 10 ? "X" : String(check)) ? digits.match(/.{4}/g)!.join("-") : null;
}

const none: ProfileDetails = { designation: null, department_id: null, specialisation: null, highest_qualification: null, further_qualifications: null, joined_on: null, orcid: null, revision: 0 };

/** One teacher's profile for somebody who may read it, or null. Without `teacher`: the reader's own. */
export async function teacherProfile(scope: Scope, teacher: string = scope.account): Promise<TeacherProfile | null> {
  if (!["faculty", "hod", "principal"].includes(scope.role) || !teacher || teacher.length > 100) return null;
  const mine = scope.role === "faculty";
  const { rows: [row] } = await db.query<{ name: string; today: string; details: ProfileDetails | null; department: string | null; departments: string[]; work: WorkItem[]; choices: TeacherProfile["choices"]; joined_as: string | null }>(
    `SELECT u.name,to_char(now() AT TIME ZONE i.timezone,'YYYY-MM-DD') AS today,
      CASE WHEN p.account_id IS NOT NULL THEN json_build_object('designation',p.designation,'department_id',p.department_id,'specialisation',p.specialisation,'highest_qualification',p.highest_qualification,
        'further_qualifications',p.further_qualifications,'joined_on',p.joined_on,'orcid',p.orcid,'revision',p.revision) END AS details,
      (SELECT d.name FROM department d WHERE d.institution_id=$1 AND d.id=p.department_id) AS department,
      ARRAY(SELECT d.name FROM department d WHERE d.institution_id=$1 AND d.id IN ${teacherDepartments("$4")} ORDER BY d.name) AS departments,
      coalesce((SELECT json_agg(json_build_object('id',w.id,'kind',w.kind,'title',w.title,'place',w.place,'year',w.year,'month',w.month,'link',w.link,'revision',w.revision)
        ORDER BY w.year DESC,w.month DESC NULLS LAST,w.title) FROM faculty_work_item w WHERE w.institution_id=$1 AND w.account_id=$4),'[]') AS work,
      CASE WHEN $5 THEN (SELECT coalesce(json_agg(json_build_object('id',d.id,'name',d.name) ORDER BY d.name),'[]') FROM department d WHERE d.institution_id=$1) ELSE '[]' END AS choices,
      CASE WHEN $5 THEN (SELECT s.designation FROM staff_join_request s WHERE s.institution_id=$1 AND s.account_id=$4 AND s.state='approved' ORDER BY s.decided_at DESC LIMIT 1) END AS joined_as
    FROM "user" u JOIN institution i ON i.id=$1 LEFT JOIN faculty_profile p ON p.institution_id=$1 AND p.account_id=u.id
    WHERE u.id=$4 AND ${readsTeacher("$4")}`, [scope.institution, scope.account, scope.role, teacher, mine]);
  return row ? { ...row, teacher, mine, details: row.details ?? none } : null;
}

export type TeacherLine = { teacher: string; name: string; departments: string[]; designation: string | null; /** What they have filled in, in words. */ filled: string[]; items: number };
/** The teachers a head or the principal may open, by name, each with what is filled in. No order of merit and no score. */
export async function teacherList(scope: Scope): Promise<TeacherLine[]> {
  if (scope.role !== "hod" && scope.role !== "principal") return [];
  const { rows } = await db.query<Omit<ProfileDetails, "revision"> & { teacher: string; name: string; departments: string[]; items: number }>(`SELECT u.id AS teacher,u.name,
      ARRAY(SELECT d.name FROM department d WHERE d.institution_id=$1 AND d.id IN ${teacherDepartments("u.id")} ORDER BY d.name) AS departments,
      p.designation,p.department_id,p.specialisation,p.highest_qualification,p.further_qualifications,p.joined_on::text,p.orcid,
      (SELECT count(*)::int FROM faculty_work_item w WHERE w.institution_id=$1 AND w.account_id=u.id) AS items
    FROM (SELECT DISTINCT m.account_id FROM membership m WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL) t JOIN "user" u ON u.id=t.account_id
    LEFT JOIN faculty_profile p ON p.institution_id=$1 AND p.account_id=u.id WHERE ${readsTeacher("u.id")} ORDER BY u.name,u.id LIMIT 1000`, [scope.institution, scope.account, scope.role]);
  return rows.map(r => ({ teacher: r.teacher, name: r.name, departments: r.departments, designation: r.designation, items: r.items, filled: [r.designation && "designation", r.department_id && "department",
    r.specialisation && "specialisation", (r.highest_qualification || r.further_qualifications) && "qualifications", r.joined_on && "joining date", r.orcid && "ORCID iD"].filter((x): x is string => !!x) }));
}

// ---- Writing: the teacher, and only their own ----------------------------------------------------------------------------
const words = (max: number) => z.string().trim().max(max, `Use at most ${max} letters.`).optional().transform(value => value || null);
const detailsInput = z.object({ designation: words(120), specialisation: words(300), highest_qualification: words(160), further_qualifications: words(600),
  department: z.union([z.literal("").transform(() => null), z.uuid("Choose a department from the list.")]).optional().transform(value => value ?? null),
  joined_on: z.union([z.literal("").transform(() => null), z.iso.date("Choose the day you joined.")]).optional().transform(value => value ?? null),
  orcid: z.string().trim().max(100).optional().transform((value, ctx) => {
    if (!value) return null;
    const orcid = readOrcid(value);
    if (!orcid) { ctx.addIssue({ code: "custom", message: "This ORCID iD has a wrong digit. Copy the 16 digits from orcid.org." }); return z.NEVER; }
    return orcid;
  }), /** Which version the page showed: 0 when nothing was saved yet. */ seen: z.coerce.number().int().min(0) });

/** The teacher's own post, held until the change is saved. */
async function lockTeacher(client: PoolClient, scope: Scope) {
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
  if (!rowCount) throw stale();
  const { rows: [{ today }] } = await client.query<{ today: string }>("SELECT to_char(clock_timestamp() AT TIME ZONE timezone,'YYYY-MM-DD') AS today FROM institution WHERE id=$1", [scope.institution]);
  return today;
}

/** Saves the teacher's details. A page that was opened before a later save changes nothing, unless it says what is already saved. */
export async function saveProfile(scope: Scope, raw: unknown) {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const x = detailsInput.parse(raw);
  return transaction(async client => {
    const today = await lockTeacher(client, scope);
    if (x.joined_on && (x.joined_on > today || x.joined_on < "1950-01-01")) throw new WorkflowError("Choose the day you joined. It cannot be in the future.", { joined_on: "Choose a day that has passed." });
    if (x.department && !(await client.query("SELECT 1 FROM department WHERE institution_id=$1 AND id=$2 FOR SHARE", [scope.institution, x.department])).rowCount)
      throw new WorkflowError("Choose a department from the list.", { department: "Choose a department from the list." });
    const values = [scope.institution, scope.account, x.designation, x.department, x.specialisation, x.highest_qualification, x.further_qualifications, x.joined_on, x.orcid];
    const { rowCount } = x.seen === 0
      ? await client.query(`INSERT INTO faculty_profile (institution_id,account_id,designation,department_id,specialisation,highest_qualification,further_qualifications,joined_on,orcid)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`, values)
      : await client.query(`UPDATE faculty_profile SET designation=$3,department_id=$4,specialisation=$5,highest_qualification=$6,further_qualifications=$7,joined_on=$8,orcid=$9,
          revision=revision+1,updated_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND revision=$10`, [...values, x.seen]);
    if (!rowCount) {
      // The second press of the same save, or an old page. The first finds its own words saved.
      const same = await client.query(`SELECT 1 FROM faculty_profile WHERE institution_id=$1 AND account_id=$2 AND (designation,department_id,specialisation,highest_qualification,further_qualifications,joined_on,orcid)
        IS NOT DISTINCT FROM ($3::text,$4::uuid,$5::text,$6::text,$7::text,$8::date,$9::text)`, values);
      if (same.rowCount) return;
      throw new WorkflowError("Nothing was saved. You changed your profile after this page was opened. Refresh to see it first.");
    }
    await audit(client, scope, scope.institution, "teacher_profile.saved", undefined, scope.account);
  });
}

export const MOST_ITEMS = 300;
const itemInput = z.object({ kind: z.enum(Object.keys(workKinds) as [WorkKind, ...WorkKind[]], "Choose what it is."), title: z.string("Write the title.").trim().min(1, "Write the title.").max(300, "Use at most 300 letters."),
  place: words(200), year: z.coerce.number("Write the year, for example 2026.").int("Write the year, for example 2026.").min(1950, "Write the year, for example 2026.").max(2100, "Write the year, for example 2026."),
  month: z.union([z.literal("").transform(() => null), z.coerce.number().int().min(1).max(12)], "Choose the month.").optional().transform(value => value ?? null),
  link: z.string().trim().max(500, "Use at most 500 letters.").optional().transform((value, ctx) => {
    if (!value) return null;
    const found = parseIdentifier(value), link = found?.doi ? `https://doi.org/${found.doi}` : found?.url;
    if (!link || link.length > 500) { ctx.addIssue({ code: "custom", message: "Write a DOI such as 10.1000/xyz123, or a link that starts with https://." }); return z.NEVER; }
    return link;
  }) });
type Item = z.output<typeof itemInput>;
const known = { item: z.uuid(), seen: z.coerce.number().int().min(1) };
const twice = () => new WorkflowError("This is already on your list.", { title: "This is already on your list for that year." });

function notAhead(x: Item, today: string) {
  const [year, month] = today.split("-").map(Number);
  if (x.year > year) throw new WorkflowError("Add it once it is done. That year has not come yet.", { year: "This year has not come yet." });
  if (x.year === year && x.month && x.month > month) throw new WorkflowError("Add it once it is done. That month has not come yet.", { month: "This month has not come yet." });
}

/** Adds one piece of work. The same send twice, or the same title twice in a year, is stored once. */
export async function addWork(scope: Scope, raw: unknown, key?: string) {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const x = itemInput.parse(raw);
  return transaction(async client => {
    notAhead(x, await lockTeacher(client, scope));
    return once(client, scope, "teacher-work", key, x, async () => {
      const { rows: [{ n }] } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM faculty_work_item WHERE institution_id=$1 AND account_id=$2", [scope.institution, scope.account]);
      if (n >= MOST_ITEMS) throw new WorkflowError(`Your list holds at most ${MOST_ITEMS} entries. Remove one first.`);
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO faculty_work_item (institution_id,account_id,kind,title,place,year,month,link) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT DO NOTHING RETURNING id`, [scope.institution, scope.account, x.kind, x.title, x.place, x.year, x.month, x.link]);
      if (!row) throw twice();
      await audit(client, scope, row.id, "teacher_profile.work_added");
      return row.id;
    });
  });
}

export async function changeWork(scope: Scope, raw: unknown) {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const x = itemInput.extend(known).parse(raw);
  return transaction(async client => {
    notAhead(x, await lockTeacher(client, scope));
    const values = [scope.institution, scope.account, x.item, x.kind, x.title, x.place, x.year, x.month, x.link];
    const { rowCount } = await client.query(`UPDATE faculty_work_item SET kind=$4,title=$5,place=$6,year=$7,month=$8,link=$9,revision=revision+1,updated_at=clock_timestamp()
      WHERE institution_id=$1 AND account_id=$2 AND id=$3 AND revision=$10`, [...values, x.seen]).catch((error: { code?: string }) => { throw error.code === "23505" ? twice() : error; });
    if (!rowCount) {
      if ((await client.query(`SELECT 1 FROM faculty_work_item WHERE institution_id=$1 AND account_id=$2 AND id=$3 AND (kind,title,place,year,month,link)
        IS NOT DISTINCT FROM ($4::text,$5::text,$6::text,$7::smallint,$8::smallint,$9::text)`, values)).rowCount) return;
      throw stale();
    }
    await audit(client, scope, x.item, "teacher_profile.work_changed");
  });
}

/** Takes one entry off the teacher's own list. */
export async function removeWork(scope: Scope, raw: unknown) {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const x = z.object(known).parse(raw);
  return transaction(async client => {
    await lockTeacher(client, scope);
    const { rowCount } = await client.query("DELETE FROM faculty_work_item WHERE institution_id=$1 AND account_id=$2 AND id=$3 AND revision=$4", [scope.institution, scope.account, x.item, x.seen]);
    if (!rowCount) throw stale();
    await audit(client, scope, x.item, "teacher_profile.work_removed");
  });
}
