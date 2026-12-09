import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { documentHint, documentMimes, maxFileBytes, type Upload } from "./files";
import type { Scope } from "./scope";

// FC-024 / CL-005: restricted faculty groups with invitations, posts, draft review and immutable numbered releases.
// Content is read only by active members who are current faculty. Department heads and the office see group names.
const unavailable = () => new WorkflowError("This group action is unavailable or the group has changed.");
const invitationDays = 7;
const activeFaculty = (account: string) =>
  `EXISTS (SELECT 1 FROM membership fm WHERE fm.institution_id=$1 AND fm.account_id=${account} AND fm.role='faculty' AND fm.ended_at IS NULL)`;
const member = (account: string, group: string) => `EXISTS (SELECT 1 FROM faculty_group_member gm WHERE gm.institution_id=$1 AND gm.group_id=${group}
  AND gm.account_id=${account} AND gm.state='active') AND ${activeFaculty(account)}`;
const text = (max: number) => z.string().trim().min(1).max(max);
// A draft is restricted once any of its versions was released as an abstract only. Its working text, reviews and files are
// then read only by its circle: the author, the group owner and members who recorded a review on the draft.
const restricted = (draft: string) => `EXISTS (SELECT 1 FROM faculty_group_release ar WHERE (ar.institution_id,ar.draft_id)=(${draft}.institution_id,${draft}.id)
  AND ar.kind='abstract')`;
const circle = (account: string, draft: string, owner: string) => `(${draft}.author_id=${account} OR ${owner}=${account} OR EXISTS (SELECT 1
  FROM faculty_group_review cr WHERE (cr.institution_id,cr.draft_id)=(${draft}.institution_id,${draft}.id) AND cr.reviewer_id=${account}))`;
const fileMimes: string[] = documentMimes;
const accountId = z.string().min(1).max(100);

const inputSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), name: text(120), purpose: text(1000) }),
  z.object({ operation: z.literal("invite"), group: z.uuid(), invitee: accountId }),
  z.object({ operation: z.literal("respond"), group: z.uuid(), decision: z.enum(["accept", "decline"]) }),
  z.object({ operation: z.literal("remove"), group: z.uuid(), member: accountId }),
  z.object({ operation: z.literal("leave"), group: z.uuid() }),
  z.object({ operation: z.literal("post"), group: z.uuid(), body: text(2000) }),
  z.object({ operation: z.literal("submit"), group: z.uuid(), title: text(160), body: text(10000) }),
  z.object({ operation: z.literal("revise"), draft: z.uuid(), body: text(10000) }),
  z.object({ operation: z.literal("review"), draft: z.uuid(), revision: z.coerce.number().int().positive(), decision: z.enum(["comment", "approve", "changes"]),
    comment: z.string().trim().max(1000).optional().transform(value => value || undefined) })
    .refine(input => input.decision === "approve" || input.comment, { message: "Add a comment.", path: ["comment"] }),
  z.object({ operation: z.literal("release"), draft: z.uuid(), revision: z.coerce.number().int().positive(),
    kind: z.enum(["full", "abstract"]).default("full"), abstract: z.string().trim().max(1500).optional().transform(value => value || undefined) })
    .refine(input => input.kind === "full" || input.abstract, { message: "Write the abstract.", path: ["abstract"] }),
]);

export type GroupResult = { id: string; existing?: boolean; version?: number };

async function lockFaculty(client: PoolClient, scope: Scope) {
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account]);
  if (scope.role !== "faculty" || !rowCount) throw unavailable();
}
// The caller's active membership of the group, locked so a concurrent removal waits; owner-only operations pass owner=true.
const callerMembership = `JOIN faculty_group_member cm ON (cm.institution_id,cm.group_id)=(g.institution_id,g.id) AND cm.account_id=$2 AND cm.state='active'`;
async function lockGroup(client: PoolClient, scope: Scope, group: string, owner = false) {
  const { rows: [row] } = await client.query<{ owner_id: string }>(`SELECT g.owner_id FROM faculty_group g ${callerMembership}
    WHERE g.institution_id=$1 AND g.id=$3 AND ${activeFaculty("$2")} FOR SHARE OF cm`, [scope.institution, scope.account, group]);
  if (!row || (owner && row.owner_id !== scope.account)) throw unavailable();
  return row;
}
// The draft, locked so revisions and releases happen one at a time, if the caller is an active member of its group and
// may read its working text (always, unless an abstract-only release limits it to the draft's circle).
async function lockDraft(client: PoolClient, scope: Scope, draft: string) {
  const { rows: [row] } = await client.query<{ group_id: string; author_id: string; owner_id: string; title: string; revision: number; readable: boolean }>(
    `SELECT d.group_id,d.author_id,g.owner_id,d.title,d.revision,(NOT ${restricted("d")} OR ${circle("$2", "d", "g.owner_id")}) AS readable
     FROM faculty_group_draft d JOIN faculty_group g ON (g.institution_id,g.id)=(d.institution_id,d.group_id)
     ${callerMembership} WHERE d.institution_id=$1 AND d.id=$3 AND ${activeFaculty("$2")} FOR UPDATE OF d FOR SHARE OF cm`, [scope.institution, scope.account, draft]);
  if (!row || !row.readable) throw unavailable();
  return row;
}
// One private file on a post or a draft revision, written in the same transaction as the post or revision.
async function attach(client: PoolClient, scope: Scope, group: string, owner: { post: string } | { draft: string; revision: number }, file: Upload) {
  if (!fileMimes.includes(file.mime) || !file.bytes.length || file.bytes.length > maxFileBytes) throw new WorkflowError(`Attach a ${documentHint}.`);
  const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO faculty_group_attachment
      (institution_id,group_id,post_id,draft_id,revision,filename,mime,bytes,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
  [scope.institution, group, "post" in owner ? owner.post : null, "draft" in owner ? owner.draft : null, "draft" in owner ? owner.revision : null,
    file.filename, file.mime, file.bytes, scope.account]);
  await audit(client, scope, row.id, "faculty_group.attachment_added", "draft" in owner ? owner.revision : undefined);
}

/** Every group write. A post, a new draft or a revision may carry one private PDF or text file. */
export function changeFacultyGroup(scope: Scope, raw: unknown, file: Upload | null = null): Promise<GroupResult> {
  const input = inputSchema.parse(raw);
  if (file && !["post", "submit", "revise"].includes(input.operation)) throw new WorkflowError("Files can be attached to posts and drafts only.");
  return transaction(async client => {
    await lockFaculty(client, scope);
    const { institution, account } = scope;
    switch (input.operation) {
    case "create": {
      const { rows: [group] } = await client.query<{ id: string }>(`INSERT INTO faculty_group (institution_id,name,purpose,owner_id) VALUES ($1,$2,$3,$4)
        ON CONFLICT DO NOTHING RETURNING id`, [institution, input.name, input.purpose, account]);
      if (!group) throw new WorkflowError("A group with this name already exists. Choose another name.");
      await client.query(`INSERT INTO faculty_group_member (institution_id,group_id,account_id,state,invited_by,joined_at)
        VALUES ($1,$2,$3,'active',$3,clock_timestamp())`, [institution, group.id, account]);
      await audit(client, scope, group.id, "faculty_group.created");
      return { id: group.id };
    }
    case "invite": {
      await lockGroup(client, scope, input.group, true);
      if (input.invitee === account) throw new WorkflowError("You are already in this group.");
      const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
        [institution, input.invitee]);
      if (!rowCount) throw new WorkflowError("Choose a current faculty colleague in this institution.");
      const { rows: [row] } = await client.query(`INSERT INTO faculty_group_member AS m (institution_id,group_id,account_id,state,invited_by,expires_at)
        VALUES ($1,$2,$3,'invited',$4,clock_timestamp()+$5::int*interval '1 day')
        ON CONFLICT (institution_id,group_id,account_id) DO UPDATE SET state='invited',invited_by=EXCLUDED.invited_by,invited_at=clock_timestamp(),
          expires_at=EXCLUDED.expires_at,joined_at=NULL,ended_at=NULL
        WHERE m.state IN ('declined','removed') OR (m.state='invited' AND m.expires_at<=clock_timestamp()) RETURNING 1`,
      [institution, input.group, input.invitee, account, invitationDays]);
      if (!row) return { id: input.group, existing: true };
      await audit(client, scope, input.group, "faculty_group.invited", undefined, input.invitee);
      return { id: input.group };
    }
    case "respond": {
      const accept = input.decision === "accept";
      const { rowCount } = await client.query(`UPDATE faculty_group_member SET state=$4,expires_at=NULL,
          joined_at=CASE WHEN $4='active' THEN clock_timestamp() END,ended_at=CASE WHEN $4='declined' THEN clock_timestamp() END
        WHERE institution_id=$1 AND group_id=$3 AND account_id=$2 AND state='invited' AND expires_at>clock_timestamp()`,
      [institution, account, input.group, accept ? "active" : "declined"]);
      if (!rowCount) throw new WorkflowError("This invitation has expired or is no longer open.");
      await audit(client, scope, input.group, accept ? "faculty_group.joined" : "faculty_group.declined");
      return { id: input.group };
    }
    case "remove":
    case "leave": {
      const group = await lockGroup(client, scope, input.group, input.operation === "remove");
      const person = input.operation === "remove" ? input.member : account;
      if (person === group.owner_id) throw new WorkflowError("The group owner stays in the group.");
      const { rowCount } = await client.query(`UPDATE faculty_group_member SET state='removed',expires_at=NULL,ended_at=clock_timestamp()
        WHERE institution_id=$1 AND group_id=$2 AND account_id=$3 AND state IN ('invited','active')`, [institution, input.group, person]);
      if (!rowCount) throw unavailable();
      await audit(client, scope, input.group, input.operation === "remove" ? "faculty_group.removed" : "faculty_group.left", undefined, person);
      return { id: input.group };
    }
    case "post": {
      await lockGroup(client, scope, input.group);
      const { rows: [post] } = await client.query<{ id: string }>("INSERT INTO faculty_group_post (institution_id,group_id,author_id,body) VALUES ($1,$2,$3,$4) RETURNING id",
        [institution, input.group, account, input.body]);
      await audit(client, scope, post.id, "faculty_group.posted");
      if (file) await attach(client, scope, input.group, { post: post.id }, file);
      return { id: post.id };
    }
    case "submit": {
      await lockGroup(client, scope, input.group);
      const { rows: [draft] } = await client.query<{ id: string }>("INSERT INTO faculty_group_draft (institution_id,group_id,author_id,title) VALUES ($1,$2,$3,$4) RETURNING id",
        [institution, input.group, account, input.title]);
      await client.query("INSERT INTO faculty_group_draft_revision (institution_id,draft_id,revision,body) VALUES ($1,$2,1,$3)", [institution, draft.id, input.body]);
      await audit(client, scope, draft.id, "faculty_group.draft_submitted", 1);
      if (file) await attach(client, scope, input.group, { draft: draft.id, revision: 1 }, file);
      return { id: draft.id };
    }
    case "revise": {
      const draft = await lockDraft(client, scope, input.draft);
      if (draft.author_id !== account) throw unavailable();
      const revision = draft.revision + 1;
      await client.query("INSERT INTO faculty_group_draft_revision (institution_id,draft_id,revision,body) VALUES ($1,$2,$3,$4)", [institution, input.draft, revision, input.body]);
      await client.query("UPDATE faculty_group_draft SET revision=$3 WHERE institution_id=$1 AND id=$2", [institution, input.draft, revision]);
      await audit(client, scope, input.draft, "faculty_group.draft_revised", revision);
      if (file) await attach(client, scope, draft.group_id, { draft: input.draft, revision }, file);
      return { id: input.draft, version: revision };
    }
    case "review": {
      const draft = await lockDraft(client, scope, input.draft);
      if (draft.author_id === account) throw new WorkflowError("Ask another member to review your draft.");
      if (draft.revision !== input.revision) throw new WorkflowError("This draft has a newer revision. Refresh and review that one.");
      const { rows: [review] } = input.decision === "comment"
        ? await client.query<{ id: string }>(`INSERT INTO faculty_group_review (institution_id,draft_id,revision,reviewer_id,kind,comment)
            VALUES ($1,$2,$3,$4,'comment',$5) RETURNING id`, [institution, input.draft, input.revision, account, input.comment])
        : await client.query<{ id: string }>(`INSERT INTO faculty_group_review AS r (institution_id,draft_id,revision,reviewer_id,kind,comment)
            VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (institution_id,draft_id,revision,reviewer_id) WHERE kind<>'comment'
            DO UPDATE SET kind=EXCLUDED.kind,comment=EXCLUDED.comment,created_at=clock_timestamp() RETURNING id`,
          [institution, input.draft, input.revision, account, input.decision, input.comment ?? null]);
      await audit(client, scope, input.draft, `faculty_group.review_${input.decision}`, input.revision);
      return { id: review.id };
    }
    case "release": {
      const draft = await lockDraft(client, scope, input.draft);
      if (draft.owner_id !== account) throw unavailable();
      if (draft.revision !== input.revision) throw new WorkflowError("This draft has a newer revision. Refresh and release that one.");
      const { rows: [released] } = await client.query<{ version: number }>("SELECT version FROM faculty_group_release WHERE institution_id=$1 AND draft_id=$2 AND revision=$3",
        [institution, input.draft, input.revision]);
      if (released) return { id: input.draft, version: released.version, existing: true };
      // Count each current member's decision on this revision; approvals from the author or the releasing owner do not count.
      const { rows: [tally] } = await client.query<{ approvals: number; changes: number }>(`SELECT
          count(*) FILTER (WHERE r.kind='approve' AND r.reviewer_id<>$4 AND r.reviewer_id<>$2)::int AS approvals,
          count(*) FILTER (WHERE r.kind='changes')::int AS changes
        FROM faculty_group_review r WHERE r.institution_id=$1 AND r.draft_id=$3 AND r.revision=$5 AND r.kind<>'comment' AND ${member("r.reviewer_id", "$6")}`,
      [institution, account, input.draft, draft.author_id, input.revision, draft.group_id]);
      if (tally.changes) throw new WorkflowError("A member asked for changes to this revision. Ask the author to revise it first.");
      if (!tally.approvals) throw new WorkflowError("Release needs an approval from a member other than the author and you.");
      const abstract = input.kind === "abstract" ? input.abstract : null;
      const { rows: [row] } = await client.query<{ version: number }>(`INSERT INTO faculty_group_release
          (institution_id,draft_id,version,revision,title,body,released_by,kind,abstract)
        SELECT $1,$2,coalesce((SELECT max(version) FROM faculty_group_release WHERE institution_id=$1 AND draft_id=$2),0)+1,$3,$4,v.body,$5,$6,$7
        FROM faculty_group_draft_revision v WHERE v.institution_id=$1 AND v.draft_id=$2 AND v.revision=$3 RETURNING version`,
      [institution, input.draft, input.revision, draft.title, account, input.kind, abstract]);
      await audit(client, scope, input.draft, input.kind === "abstract" ? "faculty_group.released_abstract" : "faculty_group.released", row.version);
      return { id: input.draft, version: row.version };
    }
    }
  });
}

export type MyGroup = { id: string; name: string; purpose: string; owner: string; mine: boolean; state: "active" | "invited"; expires_at: Date | null; members: number };
/** Groups the caller belongs to, and open invitations (name and purpose only until accepted). */
export async function myGroups(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<MyGroup>(`SELECT g.id,g.name,g.purpose,u.name AS owner,g.owner_id=$2 AS mine,m.state,m.expires_at,
      (SELECT count(*)::int FROM faculty_group_member x WHERE (x.institution_id,x.group_id)=(g.institution_id,g.id) AND x.state='active') AS members
    FROM faculty_group_member m JOIN faculty_group g ON (g.institution_id,g.id)=(m.institution_id,m.group_id) JOIN "user" u ON u.id=g.owner_id
    WHERE m.institution_id=$1 AND m.account_id=$2 AND ${activeFaculty("$2")}
      AND (m.state='active' OR (m.state='invited' AND m.expires_at>clock_timestamp()))
    ORDER BY (m.state='invited') DESC,g.name,g.id LIMIT 200`, [scope.institution, scope.account])).rows;
}

// Review turnaround: each revision is a review request, made when the revision was written. Its first review is the earliest
// review any member other than the author recorded on it (first_at is never moved by a changed decision). A request is waiting
// while it is the draft's current revision, nobody has reviewed it and it has not been released.
const requests = (where: string) => `SELECT d.group_id,d.id AS draft_id,d.title,v.revision,d.revision AS current,v.created_at AS requested_at,
    (SELECT min(r.first_at) FROM faculty_group_review r WHERE (r.institution_id,r.draft_id,r.revision)=(v.institution_id,v.draft_id,v.revision)
      AND r.reviewer_id<>d.author_id) AS first_at,
    EXISTS (SELECT 1 FROM faculty_group_release x WHERE (x.institution_id,x.draft_id,x.revision)=(v.institution_id,v.draft_id,v.revision)) AS released
  FROM faculty_group_draft d JOIN faculty_group_draft_revision v ON (v.institution_id,v.draft_id)=(d.institution_id,d.id) WHERE ${where}`;
const waiting = "(q.revision=q.current AND q.first_at IS NULL AND NOT q.released)";
const summary = `count(*)::int AS requests,count(q.first_at)::int AS reviewed,count(*) FILTER (WHERE ${waiting})::int AS waiting,
  floor(max(extract(epoch FROM clock_timestamp()-q.requested_at)) FILTER (WHERE ${waiting}))::int AS oldest_wait_seconds,
  round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM q.first_at-q.requested_at)))::int AS median_seconds`;
export type Turnaround = { requests: number; reviewed: number; waiting: number; oldest_wait_seconds: number | null; median_seconds: number | null };
export type DraftTurnaround = Turnaround & { id: string; title: string; revision: number; current_seconds: number | null };

/** Department heads and the office: group names, sizes and review turnaround numbers only, never titles or text. */
export async function groupDirectory(scope: Scope) {
  if (scope.role !== "hod" && scope.role !== "admin") return [];
  return (await db.query<{ id: string; name: string; members: number; created_at: Date; turnaround: Turnaround }>(`SELECT g.id,g.name,g.created_at,
      (SELECT count(*)::int FROM faculty_group_member x WHERE (x.institution_id,x.group_id)=(g.institution_id,g.id) AND x.state='active') AS members,
      (SELECT row_to_json(t) FROM (SELECT ${summary} FROM (${requests("d.institution_id=g.institution_id AND d.group_id=g.id")}) q) t) AS turnaround
    FROM faculty_group g WHERE g.institution_id=$1
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY g.name,g.id LIMIT 500`, [scope.institution, scope.account, scope.role])).rows;
}

/** The group owner: review turnaround for the whole group and for each draft. Null for anyone else. */
export async function reviewTurnaround(scope: Scope, group: string): Promise<{ overall: Turnaround; drafts: DraftTurnaround[] } | null> {
  if (scope.role !== "faculty" || !z.uuid().safeParse(group).success) return null;
  const args = [scope.institution, scope.account, group];
  const { rows: [owned] } = await db.query(`SELECT 1 FROM faculty_group g WHERE g.institution_id=$1 AND g.id=$3 AND g.owner_id=$2 AND ${member("$2", "g.id")}`, args);
  if (!owned) return null;
  const source = requests("d.institution_id=$1 AND d.group_id=$2");
  const [overall, drafts] = await Promise.all([
    db.query<Turnaround>(`SELECT ${summary} FROM (${source}) q`, [scope.institution, group]),
    db.query<DraftTurnaround>(`SELECT q.draft_id AS id,min(q.title) AS title,max(q.current)::int AS revision,${summary},
        floor(max(extract(epoch FROM q.first_at-q.requested_at)) FILTER (WHERE q.revision=q.current))::int AS current_seconds
      FROM (${source}) q GROUP BY q.draft_id ORDER BY max(q.requested_at) DESC,q.draft_id LIMIT 50`, [scope.institution, group]),
  ]);
  return { overall: overall.rows[0], drafts: drafts.rows };
}

export type FileLink = { id: string; filename: string };
export type Review = { id: string; reviewer: string; kind: "comment" | "approve" | "changes"; comment: string | null; revision: number; created_at: Date };
/** body and attachment are null when the version was released as an abstract only and the reader is outside the draft's circle. */
export type Release = { version: number; revision: number; title: string; kind: "full" | "abstract"; abstract: string | null; body: string | null;
  attachment: FileLink | null; released_by: string; released_at: Date };
/** body is null, and reviews empty, when an abstract-only release limits the draft to its circle and the reader is outside it. */
export type Draft = { id: string; title: string; author: string; author_id: string; revision: number; body: string | null; created_at: Date;
  restricted: boolean; attachment: FileLink | null; reviews: Review[]; releases: Release[] };
export type GroupDetail = { id: string; name: string; purpose: string; owner: string; owner_id: string;
  members: { id: string; name: string; state: "active" | "invited"; expires_at: Date | null }[];
  posts: { id: string; author: string; body: string; created_at: Date; attachment: FileLink | null }[]; drafts: Draft[] };

const fileOf = (match: string) => `(SELECT json_build_object('id',a.id,'filename',a.filename) FROM faculty_group_attachment a WHERE ${match})`;

/** Everything in a group, for its active members only; null for anyone else. */
export async function groupDetail(scope: Scope, group: string): Promise<GroupDetail | null> {
  if (scope.role !== "faculty" || !z.uuid().safeParse(group).success) return null;
  const args = [scope.institution, scope.account, group];
  const { rows: [head] } = await db.query<Omit<GroupDetail, "members" | "posts" | "drafts">>(`SELECT g.id,g.name,g.purpose,u.name AS owner,g.owner_id
    FROM faculty_group g JOIN "user" u ON u.id=g.owner_id WHERE g.institution_id=$1 AND g.id=$3 AND ${member("$2", "g.id")}`, args);
  if (!head) return null;
  const [members, posts, drafts] = await Promise.all([
    db.query<GroupDetail["members"][number]>(`SELECT m.account_id AS id,u.name,m.state,m.expires_at FROM faculty_group_member m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.group_id=$3 AND ${member("$2", "$3")}
        AND ((m.state='active' AND ${activeFaculty("m.account_id")}) OR (m.state='invited' AND m.expires_at>clock_timestamp()))
      ORDER BY (m.state='active') DESC,u.name,u.id`, args),
    db.query<GroupDetail["posts"][number]>(`SELECT p.id,u.name AS author,p.body,p.created_at,
        ${fileOf("(a.institution_id,a.post_id,a.group_id)=(p.institution_id,p.id,p.group_id)")} AS attachment
      FROM faculty_group_post p JOIN "user" u ON u.id=p.author_id
      WHERE p.institution_id=$1 AND p.group_id=$3 AND ${member("$2", "$3")} ORDER BY p.created_at DESC,p.id LIMIT 50`, args),
    db.query<Draft>(`SELECT d.id,d.title,u.name AS author,d.author_id,d.revision,d.created_at,k.restricted,
        CASE WHEN k.readable THEN v.body END AS body,
        CASE WHEN k.readable THEN ${fileOf("(a.institution_id,a.draft_id,a.revision,a.group_id)=(d.institution_id,d.id,d.revision,d.group_id)")} END AS attachment,
        CASE WHEN k.readable THEN coalesce((SELECT json_agg(json_build_object('id',r.id,'reviewer',ru.name,'kind',r.kind,'comment',r.comment,'revision',r.revision,
          'created_at',r.created_at) ORDER BY r.revision DESC,r.created_at,r.id) FROM faculty_group_review r JOIN "user" ru ON ru.id=r.reviewer_id
          WHERE (r.institution_id,r.draft_id)=(d.institution_id,d.id)),'[]') ELSE '[]' END AS reviews,
        coalesce((SELECT json_agg(json_build_object('version',x.version,'revision',x.revision,'title',x.title,'kind',x.kind,'abstract',x.abstract,
          'body',CASE WHEN x.kind='full' OR k.circle THEN x.body END,
          'attachment',CASE WHEN x.kind='full' OR k.circle THEN ${fileOf("(a.institution_id,a.draft_id,a.revision,a.group_id)=(x.institution_id,x.draft_id,x.revision,d.group_id)")} END,
          'released_by',xu.name,'released_at',x.released_at) ORDER BY x.version DESC) FROM faculty_group_release x JOIN "user" xu ON xu.id=x.released_by
          WHERE (x.institution_id,x.draft_id)=(d.institution_id,d.id)),'[]') AS releases
      FROM faculty_group_draft d JOIN faculty_group g ON (g.institution_id,g.id)=(d.institution_id,d.group_id) JOIN "user" u ON u.id=d.author_id
      JOIN faculty_group_draft_revision v ON (v.institution_id,v.draft_id,v.revision)=(d.institution_id,d.id,d.revision)
      CROSS JOIN LATERAL (SELECT r.restricted,r.circle,NOT r.restricted OR r.circle AS readable
        FROM (SELECT ${restricted("d")} AS restricted,${circle("$2", "d", "g.owner_id")} AS circle) r) k
      WHERE d.institution_id=$1 AND d.group_id=$3 AND ${member("$2", "$3")} ORDER BY d.created_at DESC,d.id LIMIT 50`, args),
  ]);
  return { ...head, members: members.rows, posts: posts.rows, drafts: drafts.rows };
}

/**
 * One private file, for a current member of its group who may read what it is attached to: any post, and a draft revision
 * unless an abstract-only release limits the draft to its circle and that revision was never released in full.
 */
export async function groupAttachment(scope: Scope, id: string) {
  if (scope.role !== "faculty" || !z.uuid().safeParse(id).success) return null;
  return (await db.query<{ filename: string; mime: string; bytes: Buffer }>(`SELECT a.filename,a.mime,a.bytes FROM faculty_group_attachment a
    JOIN faculty_group g ON (g.institution_id,g.id)=(a.institution_id,a.group_id)
    LEFT JOIN faculty_group_post p ON (p.institution_id,p.id,p.group_id)=(a.institution_id,a.post_id,a.group_id)
    LEFT JOIN faculty_group_draft d ON (d.institution_id,d.id,d.group_id)=(a.institution_id,a.draft_id,a.group_id)
    WHERE a.institution_id=$1 AND a.id=$3 AND ${member("$2", "a.group_id")}
      AND (p.id IS NOT NULL OR (d.id IS NOT NULL AND (NOT ${restricted("d")} OR ${circle("$2", "d", "g.owner_id")}
        OR EXISTS (SELECT 1 FROM faculty_group_release x WHERE (x.institution_id,x.draft_id,x.revision)=(a.institution_id,a.draft_id,a.revision) AND x.kind='full'))))`,
  [scope.institution, scope.account, id])).rows[0] ?? null;
}

/** Current faculty the group owner can invite: not already members or holding an open invitation. */
export async function inviteOptions(scope: Scope, group: string) {
  if (scope.role !== "faculty" || !z.uuid().safeParse(group).success) return [];
  return (await db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership f JOIN "user" u ON u.id=f.account_id
    WHERE f.institution_id=$1 AND f.role='faculty' AND f.ended_at IS NULL AND f.account_id<>$2
      AND EXISTS (SELECT 1 FROM faculty_group g WHERE g.institution_id=$1 AND g.id=$3 AND g.owner_id=$2 AND ${member("$2", "g.id")})
      AND NOT EXISTS (SELECT 1 FROM faculty_group_member m WHERE m.institution_id=$1 AND m.group_id=$3 AND m.account_id=f.account_id
        AND (m.state='active' OR (m.state='invited' AND m.expires_at>clock_timestamp())))
    ORDER BY u.name,u.id LIMIT 500`, [scope.institution, scope.account, group])).rows;
}
