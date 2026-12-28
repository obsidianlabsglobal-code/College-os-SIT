import type { PoolClient } from "pg";
import { z } from "zod";
import { db } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// Who opened whose private record. One row per opening: the same person opening the same thing again within ten minutes (a refresh, the
// next step of the same work) counts once. One statement for a page, however many people it shows. What a teacher sees of a whole class at
// a glance is not an opening. It is written together with the read and waited for, so nobody sees a record without the line about it.
//
// Not here on purpose: an anti-ragging report, because a line naming its reporter would reveal them (its own reveal step is in the audit
// log), and a support case is not shown to the student it is about, exactly as the case itself is not.

export const KEEP_DAYS = 365;
const AGAIN = "10 minutes";
export type Opened = "details" | "list" | "marks" | "attendance" | "fees" | "case" | "support" | "mentoring" | "file" | "application";
/** What was opened, in the student's words. */
export const openedWords: Record<Opened, string> = { details: "Your name, USN, phone and email", list: "The student list with your USN and email", marks: "Your marks", attendance: "Your attendance and the reasons you gave",
  fees: "Your fees", case: "A case or letter of yours", support: "A support case", mentoring: "Your mentoring notes", file: "A file you added", application: "An application of yours" };

/** The same for the office's log: "Personal details of Asha Sen". */
export const officeWords: Record<Opened, string> = { details: "Personal details", list: "The downloaded student list with the USN and email", marks: "Marks", attendance: "Attendance and reasons given", fees: "Fees", case: "A case or letter",
  support: "A support case", mentoring: "Mentoring notes", file: "An added file", application: "An application" };

export type Reader = { institution: string; account: string; role: Scope["role"] | "guardian" };
/** Notes that `reader` opened this about these people. Their own records are left out. */
export async function recordOpened(reader: Reader, what: Opened, subjects: readonly (string | null | undefined)[], on: Pick<PoolClient, "query"> = db) {
  const others = [...new Set(subjects.filter((s): s is string => !!s && s !== reader.account))];
  if (!others.length) return;
  await on.query(`INSERT INTO record_access (institution_id,subject_id,reader_id,reader_role,what)
    SELECT $1,s.id,$2,$3,$4 FROM unnest($5::text[]) AS s(id) WHERE NOT EXISTS (SELECT 1 FROM record_access a WHERE a.institution_id=$1 AND a.subject_id=s.id AND a.reader_id=$2
      AND a.reader_role=$3 AND a.what=$4 AND a.opened_at>clock_timestamp()-interval '${AGAIN}')`, [reader.institution, reader.account, reader.role, what, others]);
}

export type OpenedLine = { id: string; reader: string; role: Reader["role"]; what: Opened; opened_at: Date };
/** The person's own: who opened their records here, newest first. A support case about them stays with staff. */
export async function whoOpenedMine(scope: Scope): Promise<OpenedLine[]> {
  return (await db.query<OpenedLine>(`SELECT a.id::text,u.name AS reader,a.reader_role AS role,a.what,a.opened_at FROM record_access a JOIN "user" u ON u.id=a.reader_id
    WHERE a.institution_id=$1 AND a.subject_id=$2 AND a.what<>'support'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY a.opened_at DESC,a.id DESC LIMIT 50`, [scope.institution, scope.account, scope.role])).rows;
}

const day = z.string().optional().transform(v => v && z.iso.date().safeParse(v).success ? v : null);
const filterInput = z.object({ name: z.string().trim().max(120).catch("").default(""), from: day, to: day, page: z.coerce.number().int().min(1).max(1000).catch(1).default(1) });
export type AccessFilter = z.output<typeof filterInput>;
export const accessFilter = (raw: unknown): AccessFilter => filterInput.parse(raw);
export type AccessRow = OpenedLine & { subject: string; subject_id: string };
/** The office: every opening at this college, by reader or student name and date. */
export async function accessLog(scope: Scope, filter: AccessFilter): Promise<{ rows: AccessRow[]; more: boolean } | null> {
  if (scope.role !== "admin") return null;
  const named = (account: string, user: string) => `strpos(lower(coalesce((SELECT rn.name FROM record_name rn WHERE rn.institution_id=$1 AND rn.account_id=${account}),${user}.name)),lower($3))>0`;
  const { rows } = await db.query<AccessRow>(`SELECT a.id::text,r.name AS reader,a.reader_role AS role,a.what,a.opened_at,a.subject_id,${studentName("$1", "a.subject_id", "s.name")} AS subject
    FROM record_access a JOIN "user" r ON r.id=a.reader_id JOIN "user" s ON s.id=a.subject_id JOIN institution i ON i.id=a.institution_id
    WHERE a.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
      AND ($3='' OR ${named("a.reader_id", "r")} OR ${named("a.subject_id", "s")})
      AND ($4::date IS NULL OR a.opened_at>=$4::date::timestamp AT TIME ZONE i.timezone) AND ($5::date IS NULL OR a.opened_at<($5::date+1)::timestamp AT TIME ZONE i.timezone)
    ORDER BY a.opened_at DESC,a.id DESC LIMIT 51 OFFSET $6`, [scope.institution, scope.account, filter.name, filter.from, filter.to, (filter.page - 1) * 50]);
  return { rows: rows.slice(0, 50), more: rows.length > 50 };
}
