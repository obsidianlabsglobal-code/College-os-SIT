import type { PoolClient } from "pg";
import { z } from "zod";
import { audit } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// SL-017: course discussions. Anyone on the course's active roster (students and teachers) starts threads and
// replies; a teacher on the course hides posts with a reason. Hidden text stays visible to teachers only.
const unavailable = stale;
const text = (max: number) => z.string().trim().min(1).max(max);
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("start"), offering: z.uuid(), title: text(160), body: text(4000) }),
  z.object({ operation: z.literal("reply"), thread: z.uuid(), body: text(4000) }),
  z.object({ operation: z.literal("hide"), post: z.uuid(), reason: text(300) }),
]);

// Active roster entry for the caller's role on the offering, locked with its membership for the transaction.
async function onRoster(client: PoolClient, scope: Scope, offering: string, role?: "faculty") {
  if (scope.role !== "faculty" && scope.role !== "student") throw onlyFor("faculty", "student");
  if (role && scope.role !== role) throw unavailable();
  const { rowCount } = await client.query(`SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.account_id=$3 AND r.role=$4 AND r.ended_at IS NULL AND m.ended_at IS NULL
    FOR SHARE OF r,m`, [scope.institution, offering, scope.account, scope.role]);
  if (!rowCount) throw unavailable();
}

export async function changeDiscussion(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  return transaction(async client => {
    let id: string, subject: string | undefined;
    if (x.operation === "start") {
      await onRoster(client, scope, x.offering);
      id = (await client.query<{ id: string }>(
        "INSERT INTO course_discussion (institution_id,offering_id,author_id,author_role,title,body) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [scope.institution, x.offering, scope.account, scope.role, x.title, x.body])).rows[0].id;
    } else {
      const target = x.operation === "reply" ? x.thread : x.post;
      const { rows: [post] } = await client.query<{ offering_id: string; thread_id: string | null; author_id: string; hidden: boolean }>(
        "SELECT offering_id,thread_id,author_id,hidden_at IS NOT NULL AS hidden FROM course_discussion WHERE institution_id=$1 AND id=$2 FOR UPDATE",
        [scope.institution, target]);
      if (!post) throw unavailable();
      if (x.operation === "reply") {
        await onRoster(client, scope, post.offering_id);
        if (post.thread_id || post.hidden) throw unavailable();
        id = (await client.query<{ id: string }>(
          "INSERT INTO course_discussion (institution_id,offering_id,thread_id,author_id,author_role,body) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
          [scope.institution, post.offering_id, x.thread, scope.account, scope.role, x.body])).rows[0].id;
      } else {
        await onRoster(client, scope, post.offering_id, "faculty");
        if (post.hidden) throw unavailable();
        await client.query("UPDATE course_discussion SET hidden_at=clock_timestamp(),hidden_by=$3,hidden_reason=$4 WHERE institution_id=$1 AND id=$2",
          [scope.institution, x.post, scope.account, x.reason]);
        id = x.post;
        subject = post.author_id;
      }
    }
    await audit(client, scope, id, `discussion.${x.operation}`, undefined, subject);
    return id;
  });
}

export type DiscussionPost = { id: string; thread_id: string | null; title: string | null; body: string | null; author: string;
  author_role: "student" | "faculty"; mine: boolean; created_at: Date; hidden: boolean; hidden_reason: string | null };

/**
 * Threads with replies for one course, oldest reply first. Only people on the course's active roster see it.
 * A hidden post shows as removed; its text and reason are returned to teachers on the course only.
 */
export async function courseDiscussion(scope: Scope, offering: string) {
  if (scope.role !== "faculty" && scope.role !== "student") return null;
  const { rows } = await db.query<DiscussionPost>(`
    SELECT d.id,d.thread_id,CASE WHEN d.hidden_at IS NULL OR $3='faculty' THEN d.title END AS title,CASE WHEN d.hidden_at IS NULL OR $3='faculty' THEN d.body END AS body,
      ${studentName("$1", "u.id", "u.name")} AS author,d.author_role,d.author_id=$2 AS mine,d.created_at,d.hidden_at IS NOT NULL AS hidden,
      CASE WHEN $3='faculty' THEN d.hidden_reason END AS hidden_reason
    FROM course_discussion d JOIN "user" u ON u.id=d.author_id
    WHERE d.institution_id=$1 AND d.offering_id=$4
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=d.institution_id AND r.offering_id=d.offering_id AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL)
    ORDER BY d.created_at DESC,d.id LIMIT 500`, [scope.institution, scope.account, scope.role, offering]);
  // shortcut: the newest 500 posts per course are not paged; add paging if a course outgrows it.
  const threads = rows.filter(row => !row.thread_id).map(thread => ({ ...thread, replies: rows.filter(row => row.thread_id === thread.id).reverse() }));
  return threads;
}
