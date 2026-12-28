import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { clubAccess } from "./clubverse";
import { clubView } from "./club-views";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// SL-017: campus-wide and club discussions, and student reports of posts (here or in a course discussion) for moderation.
// Campus: current students, teachers and the office post; the office moderates. Club: active members post; current club
// leads and officers (scoped club grants) or the office moderate. A course post's moderator is a teacher on its roster.
const unavailable = stale;
const text = (max: number) => z.string().trim().min(1).max(max);
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("start"), club: z.uuid().optional(), title: text(160), body: text(4000) }),
  z.object({ operation: z.literal("reply"), thread: z.uuid(), body: text(4000) }),
  z.object({ operation: z.literal("hide"), post: z.uuid(), reason: text(300) }),
  z.object({ operation: z.literal("report"), kind: z.enum(["course", "community"]), post: z.uuid(), reason: text(300) }),
  z.object({ operation: z.literal("resolve"), report: z.uuid(), outcome: z.enum(["hidden", "kept"]), note: text(300) }),
]);
const roles = ["student", "faculty", "admin"];

/** Write access to a space, inside the transaction: who may post and who may moderate. */
async function spaceAccess(client: PoolClient, scope: Scope, club: string | null) {
  if (!club) return { post: true, moderate: scope.role === "admin" };
  const access = await clubAccess(client, scope, club);
  if (access.state !== "active") throw unavailable();
  return { post: access.member, moderate: access.officer || scope.role === "admin" };
}
/** A course post's roster access for the caller (students and teachers on the active roster), locked for the transaction. */
async function courseAccess(client: PoolClient, scope: Scope, offering: string) {
  if (scope.role !== "student" && scope.role !== "faculty") return { read: false, moderate: false };
  const { rowCount } = await client.query(`SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.account_id=$3 AND r.role=$4 AND r.ended_at IS NULL AND m.ended_at IS NULL FOR SHARE OF r,m`,
  [scope.institution, offering, scope.account, scope.role]);
  return { read: !!rowCount, moderate: !!rowCount && scope.role === "faculty" };
}
type Post = { club_id: string | null; thread_id: string | null; author_id: string; hidden: boolean };
const lockPost = async (client: PoolClient, scope: Scope, post: string) => (await client.query<Post>(
  "SELECT club_id,thread_id,author_id,hidden_at IS NOT NULL AS hidden FROM community_discussion WHERE institution_id=$1 AND id=$2 FOR UPDATE",
  [scope.institution, post])).rows[0];

export async function changeCommunityDiscussion(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (!roles.includes(scope.role)) throw unavailable();
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role])).rowCount) throw unavailable();
    let id: string, subject: string | undefined;
    if (x.operation === "start") {
      if (!(await spaceAccess(client, scope, x.club ?? null)).post) throw unavailable();
      id = (await client.query<{ id: string }>(`INSERT INTO community_discussion (institution_id,club_id,author_id,author_role,title,body)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, x.club ?? null, scope.account, scope.role, x.title, x.body])).rows[0].id;
    } else if (x.operation === "reply" || x.operation === "hide") {
      const post = await lockPost(client, scope, x.operation === "reply" ? x.thread : x.post);
      if (!post || post.hidden) throw unavailable();
      const access = await spaceAccess(client, scope, post.club_id);
      if (x.operation === "reply") {
        if (!access.post || post.thread_id) throw unavailable();
        id = (await client.query<{ id: string }>(`INSERT INTO community_discussion (institution_id,club_id,thread_id,author_id,author_role,body)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, post.club_id, x.thread, scope.account, scope.role, x.body])).rows[0].id;
      } else {
        if (!access.moderate) throw unavailable();
        await client.query("UPDATE community_discussion SET hidden_at=clock_timestamp(),hidden_by=$3,hidden_reason=$4 WHERE institution_id=$1 AND id=$2",
          [scope.institution, x.post, scope.account, x.reason]);
        id = x.post;
        subject = post.author_id;
      }
    } else if (x.operation === "report") {
      // Students report posts they can read and did not write.
      if (scope.role !== "student") throw onlyFor("student");
      if (x.kind === "community") {
        const post = await lockPost(client, scope, x.post);
        if (!post || post.hidden || post.author_id === scope.account) throw unavailable();
        const access = await spaceAccess(client, scope, post.club_id);
        if (!access.post) throw unavailable();
      } else {
        const { rows: [post] } = await client.query<{ offering_id: string; author_id: string; hidden: boolean }>(
          "SELECT offering_id,author_id,hidden_at IS NOT NULL AS hidden FROM course_discussion WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, x.post]);
        if (!post || post.hidden || post.author_id === scope.account || !(await courseAccess(client, scope, post.offering_id)).read) throw unavailable();
      }
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO discussion_report (institution_id,course_post_id,community_post_id,reporter_id,reason)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,
      [scope.institution, x.kind === "course" ? x.post : null, x.kind === "community" ? x.post : null, scope.account, x.reason]);
      if (!row) throw new WorkflowError("You have already reported this post.");
      id = row.id;
    } else {
      const { rows: [report] } = await client.query<{ course_post_id: string | null; community_post_id: string | null }>(
        "SELECT course_post_id,community_post_id FROM discussion_report WHERE institution_id=$1 AND id=$2 AND outcome IS NULL FOR UPDATE", [scope.institution, x.report]);
      if (!report) throw new WorkflowError("This report has already been resolved or is unavailable.");
      let table: "course_discussion" | "community_discussion", post: string, hidden: boolean;
      if (report.community_post_id) {
        const row = (await lockPost(client, scope, report.community_post_id))!;
        if (!(await spaceAccess(client, scope, row.club_id)).moderate) throw unavailable();
        [table, post, hidden, subject] = ["community_discussion", report.community_post_id, row.hidden, row.author_id];
      } else {
        const { rows: [row] } = await client.query<{ offering_id: string; author_id: string; hidden: boolean }>(
          "SELECT offering_id,author_id,hidden_at IS NOT NULL AS hidden FROM course_discussion WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, report.course_post_id]);
        if (!(await courseAccess(client, scope, row.offering_id)).moderate) throw unavailable();
        [table, post, hidden, subject] = ["course_discussion", report.course_post_id!, row.hidden, row.author_id];
      }
      if (x.outcome === "hidden" && !hidden) {
        await client.query(`UPDATE ${table} SET hidden_at=clock_timestamp(),hidden_by=$3,hidden_reason=$4 WHERE institution_id=$1 AND id=$2`,
          [scope.institution, post, scope.account, x.note]);
        await audit(client, scope, post, "discussion.hide", undefined, subject);
      }
      // Resolving one report closes every open report on the same post with the same outcome.
      await client.query(`UPDATE discussion_report SET outcome=$3,resolved_by=$4,resolved_at=clock_timestamp(),resolution_note=$5
        WHERE institution_id=$1 AND coalesce(course_post_id,community_post_id)=$2 AND outcome IS NULL`, [scope.institution, post, x.outcome, scope.account, x.note]);
      id = x.report;
    }
    await audit(client, scope, id, `discussion.${x.operation}`, undefined, subject);
    return id;
  });
}

export type CommunityPost = { id: string; thread_id: string | null; title: string | null; body: string | null; author: string; author_role: string;
  mine: boolean; created_at: Date; hidden: boolean; hidden_reason: string | null; reported: boolean };
/** Threads with replies for the campus (no club) or one club. Null when the caller cannot read the space. */
export async function communityDiscussion(scope: Scope, club: string | null) {
  if (!roles.includes(scope.role)) return null;
  let moderate: boolean;
  if (club) {
    const view = await clubView(scope, club);
    if (!view || view.club.club_state !== "active" || !(view.member || scope.role === "admin")) return null;
    moderate = view.officer || scope.role === "admin";
  } else {
    if (!(await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL",
      [scope.institution, scope.account, scope.role])).rowCount) return null;
    moderate = scope.role === "admin";
  }
  const { rows } = await db.query<CommunityPost>(`
    SELECT d.id,d.thread_id,CASE WHEN d.hidden_at IS NULL OR $4 THEN d.title END AS title,CASE WHEN d.hidden_at IS NULL OR $4 THEN d.body END AS body,
      ${studentName("$1", "u.id", "u.name")} AS author,d.author_role,d.author_id=$2 AS mine,d.created_at,d.hidden_at IS NOT NULL AS hidden,CASE WHEN $4 THEN d.hidden_reason END AS hidden_reason,
      EXISTS (SELECT 1 FROM discussion_report r WHERE r.institution_id=d.institution_id AND r.community_post_id=d.id AND r.reporter_id=$2 AND r.outcome IS NULL) AS reported
    FROM community_discussion d JOIN "user" u ON u.id=d.author_id
    WHERE d.institution_id=$1 AND d.club_id IS NOT DISTINCT FROM $3::uuid ORDER BY d.created_at DESC,d.id LIMIT 500`,
  [scope.institution, scope.account, club, moderate]);
  // shortcut: the newest 500 posts per space are not paged; add paging if a space outgrows it.
  const threads = rows.filter(r => !r.thread_id).map(t => ({ ...t, replies: rows.filter(r => r.thread_id === t.id).reverse() }));
  return { moderate, threads };
}

export type DiscussionReport = { id: string; place: string; post_id: string; title: string | null; body: string; author: string; reason: string;
  reporter: string; created_at: Date; link: string };
/** Open reports the caller may resolve: the office for campus and club posts, club leads and officers for their club,
 * teachers for posts in courses they teach. The reporter's name is shown to the moderator only. */
export async function moderationQueue(scope: Scope) {
  if (scope.role !== "faculty" && scope.role !== "admin" && scope.role !== "student") return [];
  return (await db.query<DiscussionReport>(`SELECT r.id,
      coalesce('Course: '||c.name,'Club: '||p.name,'Campus discussion') AS place,coalesce(r.course_post_id,r.community_post_id) AS post_id,
      coalesce(cd.title,cm.title) AS title,coalesce(cd.body,cm.body) AS body,${studentName("$1", "au.id", "au.name")} AS author,r.reason,${studentName("$1", "ru.id", "ru.name")} AS reporter,r.created_at,
      CASE WHEN cd.id IS NOT NULL THEN '/courses/'||cd.offering_id||'/discussion' WHEN cm.club_id IS NOT NULL THEN '/discussions?club='||cm.club_id ELSE '/discussions' END AS link
    FROM discussion_report r JOIN "user" ru ON ru.id=r.reporter_id
    LEFT JOIN course_discussion cd ON (cd.institution_id,cd.id)=(r.institution_id,r.course_post_id)
    LEFT JOIN offering o ON (o.institution_id,o.id)=(cd.institution_id,cd.offering_id) LEFT JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    LEFT JOIN community_discussion cm ON (cm.institution_id,cm.id)=(r.institution_id,r.community_post_id)
    LEFT JOIN club_proposal p ON (p.institution_id,p.id)=(cm.institution_id,cm.club_id)
    JOIN "user" au ON au.id=coalesce(cd.author_id,cm.author_id)
    WHERE r.institution_id=$1 AND r.outcome IS NULL
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND (($3='admin' AND cm.id IS NOT NULL)
        OR ($3='faculty' AND cd.id IS NOT NULL AND EXISTS (SELECT 1 FROM roster t WHERE t.institution_id=$1 AND t.offering_id=cd.offering_id
          AND t.account_id=$2 AND t.role='faculty' AND t.ended_at IS NULL))
        OR ($3 IN ('student','faculty') AND cm.club_id IS NOT NULL AND EXISTS (SELECT 1 FROM club_member k JOIN club_grant g USING (institution_id,club_id,account_id)
          JOIN club_proposal kp ON (kp.institution_id,kp.id)=(k.institution_id,k.club_id) JOIN club kc ON (kc.institution_id,kc.id)=(k.institution_id,k.club_id)
          WHERE k.institution_id=$1 AND k.club_id=cm.club_id AND k.account_id=$2 AND k.state='active' AND kc.state='active'
            AND (($3='student' AND kp.audience<>'faculty') OR ($3='faculty' AND kp.audience<>'students'))
            AND g.kind IN ('lead','officer') AND g.ended_at IS NULL AND g.valid_from<=clock_timestamp() AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp()))))
    ORDER BY r.created_at,r.id LIMIT 100`, [scope.institution, scope.account, scope.role])).rows;
}

/** A student's own reports and their outcomes. */
export async function myReports(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<{ id: string; reason: string; outcome: string | null; resolution_note: string | null; created_at: Date }>(`SELECT r.id,r.reason,r.outcome,
      CASE WHEN r.outcome='hidden' THEN r.resolution_note END AS resolution_note,r.created_at FROM discussion_report r
    WHERE r.institution_id=$1 AND r.reporter_id=$2 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY r.created_at DESC,r.id LIMIT 30`, [scope.institution, scope.account])).rows;
}
