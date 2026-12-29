import type { PoolClient } from "pg";
import { audit, offerings, WorkflowError } from "./assignments";
import { batchVisible } from "./lab-batches";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { documentHint, documentMimes, maxFileBytes, type DocumentMime, type Upload } from "./files";
import { z } from "zod";
import { fileMarks, once } from "./send-once";
import { onlyFor, stale } from "./workflow-error";

async function lockMembership(client: PoolClient, current: Scope, department?: string) {
  const result = await client.query(
    `SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3
     AND ended_at IS NULL AND ($4::uuid IS NULL OR department_id=$4) FOR SHARE`,
    [current.institution, current.account, current.role, department],
  );
  if (!result.rowCount) throw stale();
}

type NoticeTo = { department?: string | null; offering?: string | null; section?: string | null };
const unavailable = () => new WorkflowError("This audience is unavailable.");

/** Locks the author's membership for the audience. Whole college: office or principal. A department: its head or the principal.
 * A course: its current teacher. A class (section): the office, the principal, or the head of a department that teaches it. */
async function lockNoticeScope(client: PoolClient, current: Scope, { department, offering, section }: NoticeTo) {
  if ([department, offering, section].filter(Boolean).length > 1) throw unavailable();
  if (section) {
    if (current.role === "admin" || current.role === "principal") {
      await lockMembership(client,current);
      if (!(await client.query("SELECT 1 FROM section WHERE institution_id=$1 AND id=$2", [current.institution,section])).rowCount) throw unavailable();
    } else if (current.role === "hod") {
      const head = await client.query(`SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL
        AND EXISTS (SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
          WHERE o.institution_id=$1 AND o.section_id=$3 AND c.department_id=m.department_id) FOR SHARE OF m`, [current.institution,current.account,section]);
      if (!head.rowCount) throw unavailable();
    } else throw unavailable();
  } else if (current.role === "admin" && !department && !offering) {
    await lockMembership(client,current);
  } else if (current.role === "principal" && !offering) {
    await lockMembership(client,current);
    if (department && !(await client.query("SELECT 1 FROM department WHERE institution_id=$1 AND id=$2", [current.institution,department])).rowCount) throw unavailable();
  } else if (current.role === "hod" && department) {
    await lockMembership(client,current,department);
  } else if (current.role === "faculty" && offering) {
    await lockMembership(client,current);
    const roster = await client.query(
      "SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty' AND ended_at IS NULL FOR SHARE",
      [current.institution,offering,current.account],
    );
    if (!roster.rowCount) throw unavailable();
  } else {
    throw unavailable();
  }
}

export async function noticeTargets(current: Scope) {
  if (current.role === "faculty") return (await offerings(current)).map(row => ({ id: row.id, name: row.label }));
  if (current.role !== "hod" && current.role !== "principal") return [];
  return (await db.query<{ id: string; name: string }>(
    `SELECT DISTINCT d.id,d.name FROM membership m JOIN department d ON d.institution_id=m.institution_id AND (m.role='principal' OR d.id=m.department_id)
     WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL ORDER BY d.name`,
     [current.institution,current.account,current.role],
  )).rows;
}

/** Classes (sections) the member can address: every class for the office and the principal, classes taught in a head's departments. */
export async function noticeSections(current: Scope) {
  if (!["admin", "principal", "hod"].includes(current.role)) return [];
  return (await db.query<{ id: string; name: string }>(
    `SELECT s.id,s.name||coalesce(' · '||string_agg(DISTINCT d.name,', '),'') AS name FROM section s
     JOIN membership m ON m.institution_id=s.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
     LEFT JOIN offering o ON (o.institution_id,o.section_id)=(s.institution_id,s.id)
     LEFT JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
     LEFT JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
     WHERE s.institution_id=$1 GROUP BY s.id,s.name
     HAVING $3<>'hod' OR bool_or(EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod'
       AND h.ended_at IS NULL AND h.department_id=c.department_id)) ORDER BY 2`,
    [current.institution,current.account,current.role],
  )).rows;
}

/** OP-010: buildings the office can address, taken from where its rooms are. */
export async function noticeBuildings(current: Scope) {
  if (current.role !== "admin") return [];
  return (await db.query<{ name: string }>(`SELECT DISTINCT r.location AS name FROM campus_resource r WHERE r.institution_id=$1 AND r.kind='room' AND r.location<>'Not recorded'
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL) ORDER BY 1`,
  [current.institution,current.account])).rows.map(r => r.name);
}

// OP-010: someone is in a building's audience when they have a class (as a student in its batch, its teacher, or the head of its
// department) or an approved booking (as requester or supervisor) in one of its rooms between yesterday and 14 days ahead.
// `n` is the notice alias; `account` and `role` are SQL expressions for the member.
const inBuilding = (n: string, account: string, role: string) => `EXISTS (SELECT 1 FROM campus_resource br WHERE br.institution_id=${n}.institution_id AND br.kind='room' AND br.location=${n}.building AND (
    EXISTS (SELECT 1 FROM class_session s JOIN offering so ON (so.institution_id,so.id)=(s.institution_id,s.offering_id)
      JOIN course sc ON (sc.institution_id,sc.id)=(so.institution_id,so.course_id)
      WHERE (s.institution_id,s.room_id)=(br.institution_id,br.id) AND s.state IN ('published','conducted')
        AND s.slot && tstzrange(clock_timestamp()-interval '1 day',clock_timestamp()+interval '14 days') AND (
        (${role}='faculty' AND (s.faculty_id=${account} OR EXISTS (SELECT 1 FROM roster fr WHERE (fr.institution_id,fr.offering_id)=(s.institution_id,s.offering_id)
          AND fr.account_id=${account} AND fr.role='faculty' AND fr.ended_at IS NULL)))
        OR (${role}='student' AND EXISTS (SELECT 1 FROM roster sr WHERE (sr.institution_id,sr.offering_id)=(s.institution_id,s.offering_id)
          AND sr.account_id=${account} AND sr.role='student' AND sr.ended_at IS NULL) AND ${batchVisible("s",account)})
        OR (${role}='hod' AND EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=s.institution_id AND hm.account_id=${account} AND hm.role='hod'
          AND hm.department_id=sc.department_id AND hm.ended_at IS NULL))))
    OR EXISTS (SELECT 1 FROM facility_booking b WHERE (b.institution_id,b.resource_id)=(br.institution_id,br.id) AND b.state='approved'
      AND (b.requester_id=${account} OR b.supervisor_id=${account}) AND b.slot && tstzrange(clock_timestamp()-interval '1 day',clock_timestamp()+interval '14 days'))))`;

// A class (section): its students and teachers on any of its offerings, and its class mentors. Approving a student into a
// section rosters them on its offerings, so admitted students are covered without reading accounts.
const inSection = (n: string, account: string, role: string) => `(EXISTS (SELECT 1 FROM roster sr JOIN offering so ON (so.institution_id,so.id)=(sr.institution_id,sr.offering_id)
    WHERE sr.institution_id=${n}.institution_id AND so.section_id=${n}.section_id AND sr.account_id=${account} AND sr.role=${role} AND sr.ended_at IS NULL)
  OR (${role}='faculty' AND EXISTS (SELECT 1 FROM section_mentor sm WHERE sm.institution_id=${n}.institution_id AND sm.section_id=${n}.section_id
    AND sm.account_id=${account} AND sm.ended_at IS NULL))
  OR (${role}='hod' AND EXISTS (SELECT 1 FROM membership hm JOIN offering ho ON ho.institution_id=hm.institution_id AND ho.section_id=${n}.section_id
    JOIN course hc ON (hc.institution_id,hc.id)=(ho.institution_id,ho.course_id) AND hc.department_id=hm.department_id
    WHERE hm.institution_id=${n}.institution_id AND hm.account_id=${account} AND hm.role='hod' AND hm.ended_at IS NULL)))`;

/** Whether a member (`account`, `role`: SQL expressions) is in notice `n`'s audience. With `oversight`, the office and the
 * principal also read every notice (as before); without it, only the people the notice is addressed to (who get the alert). */
export const noticeAudience = (n: string, account: string, role: string, oversight: boolean) => `(
  num_nonnulls(${n}.department_id,${n}.offering_id,${n}.section_id,${n}.building)=0
  ${oversight ? `OR ${role} IN ('admin','principal')` : ""}
  OR (${n}.building IS NOT NULL AND ${inBuilding(n, account, role)})
  OR (${n}.section_id IS NOT NULL AND ${inSection(n, account, role)})
  OR (${role}='hod' AND EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=${n}.institution_id AND hm.account_id=${account} AND hm.role='hod'
    AND hm.ended_at IS NULL AND hm.department_id=coalesce(${n}.department_id,(SELECT hc.department_id FROM offering ho
      JOIN course hc ON (hc.institution_id,hc.id)=(ho.institution_id,ho.course_id) WHERE ho.institution_id=${n}.institution_id AND ho.id=${n}.offering_id))))
  OR (${role} IN ('faculty','student') AND (${n}.offering_id IS NOT NULL OR ${n}.department_id IS NOT NULL) AND EXISTS (
    SELECT 1 FROM roster r JOIN offering ro ON (ro.institution_id,ro.id)=(r.institution_id,r.offering_id)
    JOIN course rc ON (rc.institution_id,rc.id)=(ro.institution_id,ro.course_id)
    WHERE r.institution_id=${n}.institution_id AND r.account_id=${account} AND r.role=${role} AND r.ended_at IS NULL
    AND (r.offering_id=${n}.offering_id OR rc.department_id=${n}.department_id))))`;

export type NoticeFile = { id: string; name: string; size: number };
export type NoticeRecord = { id: string; title: string; body: string; author: string; audience: string; published_at: Date | null; kind: string;
  expires_on: string | null; for_guardians: boolean; mine: boolean; reached: number; opened: number; unread: boolean; /** Taken down by its author; people who had read it are told so. */ withdrawn_at: Date | null; first_posted_at: Date | null; files: NoticeFile[] };

// Who reads notice `n` (with $1 institution, $2 account, $3 role): its author, or, once published and not past its end date, its audience
// (the office and the principal read every notice). Notice files follow exactly the same rule.
// A withdrawn notice is unpublished, so nobody gets it or its files any more; people who had already read it keep one line saying it was withdrawn.
const noticeReadable = (n: string) => `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND (${n}.expires_on IS NULL OR ${n}.author_id=$2 OR ${n}.expires_on >= (clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date)
      AND ((${n}.author_id=$2 AND ${n}.author_role=$3) OR (${n}.published_at IS NOT NULL AND ${noticeAudience(n, "$2", "$3", true)}))`;
const readThenWithdrawn = (n: string) => `(${n}.withdrawn_at IS NOT NULL AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM notification nf WHERE nf.institution_id=${n}.institution_id AND nf.kind='notice' AND nf.entity_id=${n}.id AND nf.recipient_id=$2 AND nf.read_at IS NOT NULL))`;
export async function notices(current: Scope, filter: "all" | "published" | "draft", limit?: number, only?: string[]) {
  return (await db.query<NoticeRecord>(
    `SELECT n.id,n.title,CASE WHEN n.withdrawn_at IS NULL OR (n.author_id=$2 AND n.author_role=$3) THEN n.body ELSE '' END AS body,u.name AS author,n.published_at,n.withdrawn_at,n.first_posted_at,n.kind,to_char(n.expires_on,'YYYY-MM-DD') AS expires_on,n.for_guardians,
      COALESCE(d.name,c.name || ' · ' || s.name,sn.name,n.building,'Whole college') AS audience,
      (n.author_id=$2 AND n.author_role=$3) AS mine,
      -- Reach (counts only, for the author): members told in the app, and how many have opened it.
      CASE WHEN n.author_id=$2 AND n.author_role=$3 THEN (SELECT count(*) FROM notification nf WHERE nf.institution_id=n.institution_id AND nf.kind='notice' AND nf.entity_id=n.id) ELSE 0 END::int AS reached,
      CASE WHEN n.author_id=$2 AND n.author_role=$3 THEN (SELECT count(*) FROM notification nf WHERE nf.institution_id=n.institution_id AND nf.kind='notice' AND nf.entity_id=n.id AND nf.read_at IS NOT NULL) ELSE 0 END::int AS opened,
      EXISTS (SELECT 1 FROM notification nf WHERE nf.institution_id=n.institution_id AND nf.kind='notice' AND nf.entity_id=n.id AND nf.recipient_id=$2 AND nf.read_at IS NULL) AS unread,
      (SELECT coalesce(json_agg(json_build_object('id',f.id,'name',f.filename,'size',f.size) ORDER BY f.created_at,f.id),'[]')
        FROM notice_file f WHERE (f.institution_id,f.notice_id)=(n.institution_id,n.id) AND (n.withdrawn_at IS NULL OR (n.author_id=$2 AND n.author_role=$3))) AS files
      FROM notice n JOIN "user" u ON u.id=n.author_id
      LEFT JOIN department d ON (d.institution_id,d.id)=(n.institution_id,n.department_id)
      LEFT JOIN offering o ON (o.institution_id,o.id)=(n.institution_id,n.offering_id)
      LEFT JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      LEFT JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      LEFT JOIN section sn ON (sn.institution_id,sn.id)=(n.institution_id,n.section_id)
      WHERE n.institution_id=$1
      AND ($4='all' OR ($4='draft' AND n.published_at IS NULL AND n.withdrawn_at IS NULL) OR ($4='published' AND (n.published_at IS NOT NULL OR n.withdrawn_at IS NOT NULL)))
      AND ($6::uuid[] IS NULL OR n.id=ANY($6))
      -- Only the Notices page, which names its notices, shows a withdrawn one.
      AND (n.withdrawn_at IS NULL OR $6::uuid[] IS NOT NULL) AND (${noticeReadable("n")} OR ${readThenWithdrawn("n")})
      ORDER BY coalesce(n.published_at,n.first_posted_at) DESC NULLS FIRST,n.id LIMIT $5`,
    [current.institution,current.account,current.role,filter,limit ?? null,only ?? null],
  )).rows;
}

export const NOTICES_SHOWN = 30;
/** The Notices page (PR-018): the newest `show` published notices, and always every notice this member has not opened yet, their own
 * drafts, and the one a link points to, however old. `older` says whether more published notices are left out. */
export async function noticePage(current: Scope, filter: "all" | "published" | "draft", show = NOTICES_SHOWN, linked?: string) {
  const [recent, kept] = await Promise.all([
    filter === "draft" ? [] : db.query<{ id: string }>(`SELECT n.id FROM notice n WHERE n.institution_id=$1 AND ((n.published_at IS NOT NULL AND ${noticeReadable("n")})
        OR (n.withdrawn_at IS NOT NULL AND n.author_id=$2 AND n.author_role=$3) OR ${readThenWithdrawn("n")})
      ORDER BY coalesce(n.published_at,n.first_posted_at) DESC,n.id LIMIT $4`, [current.institution,current.account,current.role,show + 1]).then(r => r.rows),
    db.query<{ id: string }>(`SELECT nf.entity_id AS id FROM notification nf WHERE nf.institution_id=$1 AND nf.recipient_id=$2 AND nf.kind='notice' AND nf.read_at IS NULL
      UNION SELECT n.id FROM notice n WHERE n.institution_id=$1 AND n.author_id=$2 AND n.author_role=$3 AND n.published_at IS NULL AND n.withdrawn_at IS NULL`,
    [current.institution,current.account,current.role]).then(r => r.rows)]);
  const only = [...new Set([...recent.slice(0,show),...kept].map(n => n.id).concat(linked ?? []))];
  return { records: await notices(current,filter,undefined,only), older: recent.length > show };
}

/** One file of a notice, for someone who may read that notice; undefined otherwise. */
export async function noticeFile(current: Scope, id: string) {
  const { rows: [file] } = await db.query<{ filename: string; mime: string; bytes: Buffer }>(
    `SELECT f.filename,f.mime,f.bytes FROM notice_file f JOIN notice n ON (n.institution_id,n.id)=(f.institution_id,f.notice_id)
      WHERE f.institution_id=$1 AND f.id=$4 AND ${noticeReadable("n")}`,
    [current.institution,current.account,current.role,id]);
  return file;
}

/** SQL for `unreadNotices`: $1 institution, $2 account, $3 role. */
export const unreadNoticesSql = `(SELECT count(*)::int FROM notification nf JOIN notice n ON (n.institution_id,n.id)=(nf.institution_id,nf.entity_id)
    WHERE nf.institution_id=$1 AND nf.recipient_id=$2 AND nf.kind='notice' AND nf.read_at IS NULL AND n.published_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND ${noticeAudience("n", "$2", "$3", false)})`;
/** Unread notice alerts for the member in this workspace (the Notices badge). */
export async function unreadNotices(current: Scope) {
  return (await db.query<{ count: number }>(`SELECT ${unreadNoticesSql} AS count`, [current.institution,current.account,current.role])).rows[0].count;
}

/** Opening Notices marks the member's notice alerts there as read (this is what the author's reach counts). */
export async function markNoticesRead(current: Scope) {
  await db.query(`UPDATE notification nf SET read_at=clock_timestamp() WHERE nf.institution_id=$1 AND nf.recipient_id=$2 AND nf.kind='notice' AND nf.read_at IS NULL
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`,
  [current.institution,current.account,current.role]);
}

export function draftNotice(current: Scope, title: string, body: string, target?: string,
  extra: { kind?: "general" | "operational"; expires?: string; building?: string; forGuardians?: boolean; section?: string; files?: Upload[] } = {}, { key, publish = false }: { key?: string; /** Post it at once, in the same step. */ publish?: boolean } = {}) {
  const { files, ...rest } = extra;
  return transaction(client => once(client, current, "notice-create", key, [title, body, target, rest, fileMarks(files), publish], async () => {
    if (current.role === "admin" && target) throw unavailable();
    const to: NoticeTo = { department: current.role === "hod" || current.role === "principal" ? target : null,
      offering: current.role === "faculty" ? target : null, section: extra.section ?? null };
    await lockNoticeScope(client,current,to);
    // GU-007: only a whole-college office notice can also be shared with guardians (docs/GUARDIAN_POLICY_PROPOSAL.md).
    if (extra.forGuardians && (current.role !== "admin" || extra.building || extra.section)) throw new WorkflowError("Only a notice from the office to the whole college can be shared with guardians.", { audience: "Choose Whole college to share with guardians." });
    if (extra.building) {
      if (current.role !== "admin" || extra.kind !== "operational" || extra.section) throw new WorkflowError("Only maintenance or closure notices from the office can go to one building.", { kind: "Choose Maintenance or closure for a notice to one building." });
      if (!(await client.query("SELECT 1 FROM campus_resource WHERE institution_id=$1 AND kind='room' AND location=$2", [current.institution,extra.building])).rowCount)
        throw new WorkflowError("Choose a building from the list.");
    }
    if (extra.expires && !(await client.query("SELECT 1 FROM institution WHERE id=$1 AND $2::date >= (clock_timestamp() AT TIME ZONE timezone)::date",
      [current.institution,extra.expires])).rowCount) throw new WorkflowError("Choose an end date from today onwards.", { expires: "Choose today or a later day." });
    const { rows: [notice] } = await client.query<{ id: string }>(
      "INSERT INTO notice (institution_id,author_id,author_role,department_id,offering_id,section_id,title,body,kind,expires_on,building,for_guardians) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12) RETURNING id",
      [current.institution,current.account,current.role,to.department,to.offering,to.section,title,body,extra.kind ?? "general",extra.expires ?? null,extra.building ?? null,extra.forGuardians === true],
    );
    for (const file of extra.files ?? []) {
      if (!documentMimes.includes(file.mime as DocumentMime) || !file.bytes.length || file.bytes.length > maxFileBytes) throw new WorkflowError(`Attach a ${documentHint}.`);
      await client.query("INSERT INTO notice_file (institution_id,notice_id,filename,mime,bytes,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)",
        [current.institution,notice.id,file.filename,file.mime,file.bytes,current.account]);
    }
    await audit(client,current,notice.id,"notice.drafted");
    if (publish) await postNotice(client,current,notice.id);
    return notice.id;
  }));
}
async function postNotice(client: PoolClient, current: Scope, id: string) {
  await client.query("UPDATE notice SET published_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [current.institution,id]);
  await audit(client,current,id,"notice.published");
}

/** Publishing writes the notice.published audit event; the worker then tells the audience (rule notice-published-notify). */
export function publishNotice(current: Scope, id: string) {
  return transaction(async client => {
    const { rows: [notice] } = await client.query<{ department_id: string | null; offering_id: string | null; section_id: string | null; published_at: Date | null; withdrawn_at: Date | null }>(
      "SELECT department_id,offering_id,section_id,published_at,withdrawn_at FROM notice WHERE institution_id=$1 AND id=$2 AND author_id=$3 AND author_role=$4 FOR UPDATE",
      [current.institution,id,current.account,current.role],
    );
    if (!notice) throw new WorkflowError("This notice is unavailable.");
    await lockNoticeScope(client,current,{ department: notice.department_id, offering: notice.offering_id, section: notice.section_id });
    if (notice.published_at) return;
    if (notice.withdrawn_at) throw new WorkflowError("You withdrew this notice. Post a new one instead.");
    await postNotice(client,current,id);
  });
}

/** The author withdraws a posted notice: nobody new can read it, its files close and its alerts stop. People who had read it see that it was
 * withdrawn. The words, the time it was posted and every step stay on the record. */
export function withdrawNotice(current: Scope, id: string) {
  return transaction(async client => {
    await lockMembership(client,current);
    const { rows: [notice] } = await client.query<{ published_at: Date | null; withdrawn_at: Date | null }>(
      "SELECT published_at,withdrawn_at FROM notice WHERE institution_id=$1 AND id=$2 AND author_id=$3 AND author_role=$4 FOR UPDATE", [current.institution,id,current.account,current.role]);
    if (!notice || (!notice.published_at && !notice.withdrawn_at)) throw stale();
    if (notice.withdrawn_at) return;
    await client.query("UPDATE notice SET first_posted_at=published_at,published_at=NULL,withdrawn_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [current.institution,id]);
    await audit(client,current,id,"notice.withdrawn");
  });
}

export type QueueView = "mine" | "unassigned" | "all" | "desk";
// OP-012: the desks a request can be routed to, and the kinds of request a student can make.
export const desks = ["general", "examinations", "accounts", "library", "transport"] as const;
export type Desk = typeof desks[number];
export const requestCategories = ["enrollment_letter", "examinations", "fees", "library", "transport", "other"] as const;
export type RequestCategory = typeof requestCategories[number];
/** What each kind of request is called on every page. */
export const requestNames: Record<RequestCategory, string> = { enrollment_letter: "Bonafide certificate", examinations: "Examinations", fees: "Fees and payments", library: "Library", transport: "Transport", other: "Something else" };
/** OP-012 / OP-013: `account` may own and act on a request on `desk` while a current office member and, for any desk but the
 * general office, a current member of that desk. */
const deskStaff = (desk: string, account: string) => `(EXISTS (SELECT 1 FROM membership dm WHERE dm.institution_id=$1 AND dm.account_id=${account}
    AND dm.role='admin' AND dm.ended_at IS NULL) AND (${desk}='general' OR EXISTS (SELECT 1 FROM service_desk_member dk WHERE dk.institution_id=$1
    AND dk.desk=${desk} AND dk.account_id=${account} AND dk.removed_at IS NULL)))`;
const myDesk = (desk: string) => `EXISTS (SELECT 1 FROM service_desk_member md WHERE md.institution_id=$1 AND md.desk=${desk} AND md.account_id=$2 AND md.removed_at IS NULL)`;

// Which requests belong to an office view ($1 institution, $2 account, $3 role, $4 view); a student always sees their own.
const inRequestView = (r: string) => `(${r}.institution_id=$1 AND ($3='admin' OR ${r}.student_id=$2)
     AND ($4='all' OR $3<>'admin' OR ($4='mine' AND ${r}.assigned_to=$2) OR ($4='unassigned' AND ${r}.assigned_to IS NULL AND ${r}.status IN ('submitted','in_progress'))
       OR ($4='desk' AND ${myDesk(`${r}.desk`)}))
     AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL))`;

/** `open` leaves out closed requests: My work needs only what still waits, and needs all of it. `only` keeps the given ids (requestPage). */
export async function requests(current: Scope, view: QueueView = "all", { open = false, only }: { open?: boolean; only?: string[] } = {}) {
  if (current.role !== "admin" && current.role !== "student") return [];
  return (await db.query<{ id: string; student: string; description: string; status: string; /** Taken back by the student before anybody acted. */ withdrawn: boolean; outcome: string | null; handler: string | null;
    assigned_to: string | null; assignee: string | null; created_at: Date; category: RequestCategory; desk: Desk; my_desk: boolean; can_act: boolean; by_guardian: boolean;
    certificate_id: string | null; certificate_state: "draft" | "issued" | "revoked" | null }>(
    `SELECT r.id,${studentName("r.institution_id", "r.student_id", "s.name")} AS student,r.description,r.status,r.withdrawn_at IS NOT NULL AS withdrawn,r.outcome,CASE WHEN r.withdrawn_at IS NULL THEN h.name END AS handler,r.assigned_to,a.name AS assignee,r.created_at,r.category,r.desk,
       r.guardian_link_id IS NOT NULL AS by_guardian,k.id AS certificate_id,k.state AS certificate_state,
       ($3='admin' AND ${myDesk("r.desk")}) AS my_desk,($3='admin' AND ${deskStaff("r.desk", "$2")}) AS can_act
     FROM service_request r JOIN "user" s ON s.id=r.student_id LEFT JOIN "user" h ON h.id=r.handled_by LEFT JOIN "user" a ON a.id=r.assigned_to
     -- The certificate prepared from this request (students see it once issued).
     LEFT JOIN certificate k ON (k.institution_id,k.request_id)=(r.institution_id,r.id) AND ($3='admin' OR k.state<>'draft')
     WHERE ${inRequestView("r")} AND (NOT $5 OR r.status IN ('submitted','in_progress')) AND ($6::uuid[] IS NULL OR r.id=ANY($6))
     ORDER BY ($3='admin' AND ${myDesk("r.desk")}) DESC,r.created_at DESC,r.id`, [current.institution,current.account,current.role,view,open,only ?? null],
  )).rows;
}

export const CLOSED_REQUESTS_SHOWN = 20;
export type RequestCounts = Record<"submitted" | "in_progress" | "resolved" | "declined", number>;
/** The service requests page (PR-026): every open request of the view, the `show` most recently closed ones, and the one a link opens,
 * however old. Open ones come first. `older` says whether more closed ones are left out; `counts` covers the whole view, shown or not. */
export async function requestPage(current: Scope, view: QueueView = "all", show = CLOSED_REQUESTS_SHOWN, linked?: string) {
  const none: RequestCounts = { submitted: 0, in_progress: 0, resolved: 0, declined: 0 };
  if (current.role !== "admin" && current.role !== "student") return { records: [], older: false, counts: none };
  const values = [current.institution,current.account,current.role,view];
  const [open, closed, totals] = await Promise.all([
    db.query<{ id: string }>(`SELECT r.id FROM service_request r WHERE ${inRequestView("r")} AND r.status IN ('submitted','in_progress')`, values),
    db.query<{ id: string }>(`SELECT r.id FROM service_request r WHERE ${inRequestView("r")} AND r.status IN ('resolved','declined')
      ORDER BY r.closed_at DESC,r.id LIMIT $5`, [...values,show + 1]),
    db.query<{ status: keyof RequestCounts; n: number }>(`SELECT r.status,count(*)::int AS n FROM service_request r WHERE ${inRequestView("r")} AND r.withdrawn_at IS NULL GROUP BY r.status`, values)]);
  const link = z.uuid().safeParse(linked).success ? linked! : null;
  const ids = [...new Set([...open.rows,...closed.rows.slice(0,show)].map(r => r.id).concat(link ?? []))];
  const waiting = (r: { status: string }) => r.status === "submitted" || r.status === "in_progress";
  const rows = await requests(current,view,{ only: ids });
  return { records: [...rows.filter(waiting),...rows.filter(r => !waiting(r))], older: closed.rows.length > show,
    counts: totals.rows.reduce((all,r) => ({ ...all,[r.status]: r.n }),none) };
}

/** Active administrative staff who can own a request, with the desks each is on (OP-012). */
export async function requestStaff(current: Scope) {
  if (current.role !== "admin") return [];
  return (await db.query<{ id: string; name: string; desks: Desk[] }>(
    `SELECT u.id,u.name,array_remove(array_agg(DISTINCT k.desk),NULL) AS desks FROM membership m JOIN "user" u ON u.id=m.account_id
     LEFT JOIN service_desk_member k ON k.institution_id=m.institution_id AND k.account_id=m.account_id AND k.removed_at IS NULL
     WHERE m.institution_id=$1 AND m.role='admin' AND m.ended_at IS NULL
     AND EXISTS (SELECT 1 FROM membership c WHERE c.institution_id=$1 AND c.account_id=$2 AND c.role='admin' AND c.ended_at IS NULL)
     GROUP BY u.id,u.name ORDER BY u.name`, [current.institution,current.account])).rows;
}

/** Assign an open request to an active admin. Reassignment is allowed; the change is audited and notifies the assignee. */
export async function assignRequest(current: Scope, id: string, assignee: string) {
  if (current.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    await lockMembership(client,current);
    const staff = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [current.institution,assignee]);
    if (!staff.rowCount) throw new WorkflowError("Choose an active administrative staff member.");
    // OP-012 / OP-013: a request on a desk goes only to that desk's current members.
    const { rows: [onDesk] } = await client.query<{ ok: boolean }>(`SELECT ${deskStaff("r.desk", "$3")} AS ok FROM service_request r
      WHERE r.institution_id=$1 AND r.id=$2`, [current.institution,id,assignee]);
    if (onDesk && !onDesk.ok) throw new WorkflowError("Choose a current member of the desk that handles this request.");
    const result = await client.query(
      `UPDATE service_request SET assigned_to=$3,assigned_at=clock_timestamp()
       WHERE institution_id=$1 AND id=$2 AND status IN ('submitted','in_progress') AND assigned_to IS DISTINCT FROM $3`,
      [current.institution,id,assignee]);
    if (!result.rowCount) throw new WorkflowError("This request is unavailable, closed or already assigned to that person.");
    await audit(client,current,id,"service_request.assigned");
  });
}

export async function createRequest(current: Scope, description: string, category: RequestCategory = "enrollment_letter", key?: string) {
  if (current.role !== "student") throw onlyFor("student");
  const kind = z.enum(requestCategories).parse(category);
  return transaction(client => once(client, current, "request-create", key, [kind, description], async () => {
    await lockMembership(client,current);
    // OP-012: the kind's desk when it has a current member, otherwise the general office.
    const { rows: [request] } = await client.query<{ id: string }>(
      `INSERT INTO service_request (institution_id,student_id,description,category,desk)
       SELECT $1,$2,$3,$4,coalesce((SELECT rt.desk FROM service_request_route rt WHERE rt.institution_id=$1 AND rt.category=$4
         AND (rt.desk='general' OR EXISTS (SELECT 1 FROM service_desk_member k JOIN membership m ON m.institution_id=k.institution_id AND m.account_id=k.account_id
           AND m.role='admin' AND m.ended_at IS NULL WHERE k.institution_id=$1 AND k.desk=rt.desk AND k.removed_at IS NULL))),'general')
       RETURNING id`,
      [current.institution,current.account,description,kind],
    );
    await audit(client,current,request.id,"service_request.submitted");
    return request.id;
  }));
}

/** A student takes back their own request while nobody at the office has taken it up. It stays on the record, marked as taken back. */
export function takeBackRequest(current: Scope, id: string) {
  if (current.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    await lockMembership(client,current);
    const { rows: [row] } = await client.query<{ status: string; assigned_to: string | null; withdrawn: boolean; prepared: boolean }>(`SELECT r.status,r.assigned_to,r.withdrawn_at IS NOT NULL AS withdrawn,
        EXISTS (SELECT 1 FROM certificate k WHERE (k.institution_id,k.request_id)=(r.institution_id,r.id)) AS prepared
      FROM service_request r WHERE r.institution_id=$1 AND r.id=$2 AND r.student_id=$3 AND r.guardian_link_id IS NULL FOR UPDATE OF r`, [current.institution,id,current.account]);
    if (!row) throw stale();
    if (row.withdrawn) return;
    if (row.status !== "submitted" || row.assigned_to || row.prepared) throw new WorkflowError("The office has already taken up this request, so it cannot be taken back. Ask the office if you no longer need it.");
    await client.query(`UPDATE service_request SET status='declined',handled_by=$3,outcome='Taken back by the student.',closed_at=clock_timestamp(),withdrawn_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2`, [current.institution,id,current.account]);
    await audit(client,current,id,"service_request.withdrawn");
  });
}

export async function advanceRequest(current: Scope, id: string, next: "in_progress" | "resolved" | "declined", outcome?: string) {
  if (current.role !== "admin") throw onlyFor("admin");
  if (next !== "in_progress" && !outcome?.trim()) throw new WorkflowError("Record the outcome before closing this request.");
  return transaction(client => moveRequest(client,current,id,next,outcome));
}

/** The request state machine (submitted → in progress → resolved or declined) inside the caller's transaction, so another
 * write (issuing a certificate, lib/certificates.ts) and the request's move commit or fail together. Only the request's owner,
 * or desk staff while it is unassigned, may move it. Resolving or declining tells the student (rules request-*-notify). */
export async function moveRequest(client: PoolClient, current: Scope, id: string, next: "in_progress" | "resolved" | "declined", outcome?: string) {
  if (current.role !== "admin") throw onlyFor("admin");
  if (next !== "in_progress" && !outcome?.trim()) throw new WorkflowError("Record the outcome before closing this request.");
  await lockMembership(client,current);
  const result = await client.query(
    `UPDATE service_request SET status=$3, handled_by=$4, outcome=$5,
        closed_at=CASE WHEN $3='in_progress' THEN NULL ELSE clock_timestamp() END,
        assigned_to=coalesce(assigned_to,$4), assigned_at=coalesce(assigned_at,clock_timestamp())
     WHERE institution_id=$1 AND id=$2 AND (assigned_to=$4 OR (assigned_to IS NULL AND ${deskStaff("service_request.desk", "$4")})) AND (
       ($3='in_progress' AND status='submitted') OR
       ($3 IN ('resolved','declined') AND status='in_progress'))`,
    [current.institution,id,next,current.account,next === "in_progress" ? null : outcome],
  );
  if (!result.rowCount) throw new WorkflowError("This request is unavailable, assigned to someone else, or has already changed.");
  await audit(client,current,id,`service_request.${next}`);
}

/** For issuing a certificate prepared from a request: the office member who issues it takes the request over (any current
 * office member who may act on the request's desk, not only whoever prepared the draft), recorded as an assignment like
 * assignRequest, so the issuer then resolves it through moveRequest as its owner. Nothing changes if they already own it. */
export async function takeOverRequest(client: PoolClient, current: Scope, id: string) {
  if (current.role !== "admin") throw onlyFor("admin");
  await lockMembership(client,current);
  const { rowCount } = await client.query(`UPDATE service_request SET assigned_to=$3,assigned_at=clock_timestamp()
    WHERE institution_id=$1 AND id=$2 AND status IN ('submitted','in_progress') AND assigned_to IS DISTINCT FROM $3
      AND ${deskStaff("service_request.desk", "$3")}`, [current.institution,id,current.account]);
  if (rowCount) await audit(client,current,id,"service_request.assigned");
}

/** For preparing a certificate from a request: locks an open enrollment-letter request that `current` may act on, starts its
 * review if it was still waiting, and returns the student who asked. */
export async function takeLetterRequest(client: PoolClient, current: Scope, id: string) {
  const { rows: [request] } = await client.query<{ student_id: string; status: string }>(
    `SELECT student_id,status FROM service_request WHERE institution_id=$1 AND id=$2 AND category='enrollment_letter'
       AND status IN ('submitted','in_progress') AND (assigned_to=$3 OR (assigned_to IS NULL AND ${deskStaff("desk", "$3")})) FOR UPDATE`,
    [current.institution,id,current.account]);
  if (!request) throw new WorkflowError("Only an open bonafide certificate request that you handle can become a certificate.");
  if (request.status === "submitted") await moveRequest(client,current,id,"in_progress");
  return request.student_id;
}

export type DeskBoard = { desks: { desk: Desk; members: { id: string; account: string; name: string }[] }[]; routes: { category: RequestCategory; desk: Desk }[] };
/** OP-012: who is on each desk and which desk handles each kind of request, for the office. Kinds without a rule go to the general office. */
export async function serviceDesks(current: Scope): Promise<DeskBoard | null> {
  if (current.role !== "admin") return null;
  const office = "EXISTS (SELECT 1 FROM membership c WHERE c.institution_id=$1 AND c.account_id=$2 AND c.role='admin' AND c.ended_at IS NULL)";
  const [members, routes] = await Promise.all([
    db.query<{ desk: Desk; id: string; account: string; name: string }>(`SELECT k.desk,k.id,k.account_id AS account,u.name FROM service_desk_member k
      JOIN "user" u ON u.id=k.account_id JOIN membership m ON m.institution_id=k.institution_id AND m.account_id=k.account_id AND m.role='admin' AND m.ended_at IS NULL
      WHERE k.institution_id=$1 AND k.removed_at IS NULL AND ${office} ORDER BY k.desk,u.name`, [current.institution,current.account]),
    db.query<{ category: RequestCategory; desk: Desk }>(`SELECT category,desk FROM service_request_route WHERE institution_id=$1 AND ${office}`, [current.institution,current.account]),
  ]);
  const routed = new Map(routes.rows.map(r => [r.category, r.desk]));
  return { desks: desks.filter(d => d !== "general").map(desk => ({ desk, members: members.rows.filter(m => m.desk === desk) })),
    routes: requestCategories.map(category => ({ category, desk: routed.get(category) ?? "general" })) };
}

const staffedDesk = z.enum(["examinations", "accounts", "library", "transport"]);
/** OP-012: the office puts a current office staff member on a desk. */
export async function addDeskMember(current: Scope, raw: unknown) {
  const input = z.object({ desk: staffedDesk, account: z.string().trim().min(1).max(200) }).parse(raw);
  if (current.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    await lockMembership(client,current);
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [current.institution,input.account])).rowCount) throw new WorkflowError("Choose a current member of the office staff.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>("INSERT INTO service_desk_member (institution_id,desk,account_id,added_by) VALUES ($1,$2,$3,$4) RETURNING id",
        [current.institution,input.desk,input.account,current.account]);
      await audit(client,current,row.id,"service_desk.member_added",undefined,input.account);
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This person is already on that desk.");
      throw error;
    }
  });
}

/** OP-012: the office takes someone off a desk. Requests they own stay with them until reassigned. */
export async function removeDeskMember(current: Scope, raw: unknown) {
  const id = z.uuid().parse(raw);
  if (current.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    await lockMembership(client,current);
    const { rows: [row] } = await client.query<{ account_id: string }>(`UPDATE service_desk_member SET removed_at=clock_timestamp(),removed_by=$3
      WHERE institution_id=$1 AND id=$2 AND removed_at IS NULL RETURNING account_id`, [current.institution,id,current.account]);
    if (!row) throw new WorkflowError("This desk place is unavailable or already removed.");
    await audit(client,current,id,"service_desk.member_removed",undefined,row.account_id);
  });
}

/** OP-012: the office decides which desk handles a kind of request. */
export async function setRequestRoute(current: Scope, raw: unknown) {
  const input = z.object({ category: z.enum(requestCategories), desk: z.enum(desks) }).parse(raw);
  if (current.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    await lockMembership(client,current);
    await client.query(`INSERT INTO service_request_route (institution_id,category,desk,updated_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id,category) DO UPDATE SET desk=EXCLUDED.desk,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [current.institution,input.category,input.desk,current.account]);
    await audit(client,current,current.institution,"service_desk.route_set");
  });
}

/** OP-012: the office moves an open request to another desk. An owner who is not on the new desk is released. */
export async function rerouteRequest(current: Scope, raw: unknown) {
  const input = z.object({ id: z.uuid(), desk: z.enum(desks) }).parse(raw);
  if (current.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    await lockMembership(client,current);
    const { rowCount } = await client.query(`UPDATE service_request r SET desk=$3,
        assigned_to=CASE WHEN r.assigned_to IS NOT NULL AND ${deskStaff("$3::text", "r.assigned_to")} THEN r.assigned_to END,
        assigned_at=CASE WHEN r.assigned_to IS NOT NULL AND ${deskStaff("$3::text", "r.assigned_to")} THEN r.assigned_at END
      WHERE r.institution_id=$1 AND r.id=$2 AND r.status IN ('submitted','in_progress') AND r.desk<>$3`, [current.institution,input.id,input.desk]);
    if (!rowCount) throw new WorkflowError("This request is closed or already on that desk.");
    await audit(client,current,input.id,"service_request.rerouted");
  });
}

/** Who the author's newest notice went to, as the notice form names it, so the next one starts there. */
export async function lastAudience(current: Scope) {
  const { rows: [n] } = await db.query<{ audience: string }>(`SELECT CASE WHEN n.offering_id IS NOT NULL THEN 'offering:'||n.offering_id WHEN n.section_id IS NOT NULL THEN 'section:'||n.section_id
      WHEN n.department_id IS NOT NULL THEN 'department:'||n.department_id ELSE 'college' END AS audience
    FROM notice n WHERE n.institution_id=$1 AND n.author_id=$2 AND n.author_role=$3 AND n.building IS NULL AND n.published_at IS NOT NULL ORDER BY n.published_at DESC LIMIT 1`,
  [current.institution,current.account,current.role]);
  return n?.audience;
}

/** Whether the member has published a notice in this role (the staff "first steps" card on Today stops showing after that). */
export async function hasPublishedNotice(current: Scope) {
  return (await db.query("SELECT 1 FROM notice WHERE institution_id=$1 AND author_id=$2 AND author_role=$3 AND published_at IS NOT NULL LIMIT 1",
    [current.institution,current.account,current.role])).rowCount === 1;
}
