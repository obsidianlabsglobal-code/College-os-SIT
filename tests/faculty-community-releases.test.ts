// covers: FC-024
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { parseUpload, type Upload } from "../lib/files";
import { changeFacultyGroup, groupAttachment, groupDetail, groupDirectory, reviewTurnaround } from "../lib/faculty-communities";
import { duration } from "../app/communities/duration";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, owner } from "./aura-catalog-support";

after(async () => { await Promise.all([owner.end(), db.end()]); });

const text = (filename: string, body: string): Upload => ({ filename, mime: "text/plain", bytes: Buffer.from(body) });
const pdf = (filename: string): Upload => ({ filename, mime: "application/pdf", bytes: Buffer.from("%PDF-1.4\n% fictional filter notes\n%%EOF\n") });
const hours = (n: number) => n * 3600;

test("turnaround is shown in plain words", () => {
  assert.deepEqual([null, 30, 600, hours(3), hours(3) + 300, hours(25), hours(48)].map(duration),
    ["None yet", "Under a minute", "10 minutes", "3 hours", "3 hours 5 minutes", "1 day 1 hour", "2 days"]);
});

test("faculty groups keep files private, release abstract-only versions and measure review turnaround", async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  const [lead, peer, hod, office, student, tenant] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("hod", "hod"),
    actor("admin", "admin"), actor("student", "student"), actor("tenant", "faculty", f.otherInstitution)]);
  const tag = randomUUID().slice(0, 8);
  const temps = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const [reviewer, newcomer, stranger, leaver]: Scope[] = temps.map(account => ({ institution: f.institution, account, role: "faculty" }));
  let group = "";
  try {
    for (const [n, id] of temps.entries()) {
      await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `Fictional colleague ${n + 1} ${tag}`, `${id}@nexus.example.invalid`]);
      await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'faculty')", [f.institution, id]);
    }
    group = (await changeFacultyGroup(lead, { operation: "create", name: `Fictional antenna circle ${tag}`, purpose: "Fictional drafts on antenna arrays." })).id;
    const join = async (scope: Scope) => {
      await changeFacultyGroup(lead, { operation: "invite", group, invitee: scope.account });
      await changeFacultyGroup(scope, { operation: "respond", group, decision: "accept" });
    };
    for (const scope of [peer, reviewer, leaver]) await join(scope);
    const files = async () => (await owner.query<{ id: string; post_id: string | null; draft_id: string | null; revision: number | null; mime: string; size: number;
      uploaded_by: string }>(`SELECT id,post_id,draft_id,revision,mime,octet_length(bytes)::int AS size,uploaded_by FROM faculty_group_attachment
      WHERE institution_id=$1 AND group_id=$2 ORDER BY created_at`, [f.institution, group])).rows;

    // Private attachments: one PDF or text file on a post, written with it; anything else is refused and nothing is kept.
    await assert.rejects(async () => parseUpload(new File(["not a pdf"], "notes.pdf", { type: "application/pdf" })), /valid PDF or UTF-8 text/);
    await assert.rejects(async () => changeFacultyGroup(peer, { operation: "post", group, body: "Fictional sketch." },
      { filename: "sketch.svg", mime: "image/svg+xml", bytes: Buffer.from("<svg/>") }), /PDF or text file/);
    await assert.rejects(async () => changeFacultyGroup(peer, { operation: "post", group, body: "Too big." }, text("big.txt", "x".repeat(4 * 1024 * 1024 + 1))), /up to 4 MiB/);
    await assert.rejects(async () => changeFacultyGroup(lead, { operation: "invite", group, invitee: stranger.account }, text("a.txt", "a")), /posts and drafts only/);
    await assert.rejects(async () => changeFacultyGroup(stranger, { operation: "post", group, body: "Hello" }, text("a.txt", "a")), /unavailable/);
    assert.deepEqual(await files(), []);
    assert.equal((await groupDetail(lead, group))?.posts.length, 0);
    const post = (await changeFacultyGroup(peer, { operation: "post", group, body: "Fictional reading list attached." }, text("reading-list.txt", "Fictional reading list"))).id;
    const [postFile] = await files();
    assert.deepEqual([postFile.post_id, postFile.draft_id, postFile.mime, postFile.size, postFile.uploaded_by], [post, null, "text/plain", 22, peer.account]);
    assert.deepEqual((await groupDetail(lead, group))?.posts[0].attachment, { id: postFile.id, filename: "reading-list.txt" });
    for (const scope of [lead, peer, reviewer, leaver]) assert.equal((await groupAttachment(scope, postFile.id))?.bytes.toString(), "Fictional reading list");
    for (const scope of [stranger, hod, office, student, tenant, { ...tenant, institution: f.institution }, { ...lead, institution: f.otherInstitution }, { ...lead, role: "hod" as const }]) {
      assert.equal(await groupAttachment(scope, postFile.id), null);
    }
    assert.equal(await groupAttachment(lead, "not-a-uuid"), null);
    await assert.rejects(async () => owner.query("UPDATE faculty_group_attachment SET filename='x.txt' WHERE institution_id=$1 AND id=$2", [f.institution, postFile.id]), /cannot be changed/);

    // Removed members and ended faculty lose downloads at once.
    await changeFacultyGroup(lead, { operation: "remove", group, member: leaver.account });
    assert.equal(await groupAttachment(leaver, postFile.id), null);
    await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [f.institution, reviewer.account]);
    assert.equal(await groupAttachment(reviewer, postFile.id), null);
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, reviewer.account]);

    // Drafts and revisions carry files too.
    const draft = (await changeFacultyGroup(peer, { operation: "submit", group, title: "Fictional array abstract", body: "Fictional draft one." }, pdf("draft-one.pdf"))).id;
    await assert.rejects(async () => changeFacultyGroup(reviewer, { operation: "revise", draft, body: "Not mine" }, text("x.txt", "x")), /unavailable/);
    await changeFacultyGroup(reviewer, { operation: "review", draft, revision: 1, decision: "comment", comment: "Fictional: add the setup." });
    await changeFacultyGroup(peer, { operation: "revise", draft, body: "Fictional draft two with setup." }, text("setup.txt", "Fictional setup"));
    const byRevision: Record<string, string> = Object.fromEntries((await files()).filter(file => file.draft_id === draft).map(file => [file.revision, file.id]));
    assert.deepEqual(Object.keys(byRevision), ["1", "2"]);
    assert.equal((await groupAttachment(reviewer, byRevision[1]))?.mime, "application/pdf");
    assert.equal((await groupDetail(reviewer, group))?.drafts[0].attachment?.filename, "setup.txt");

    // A changed decision keeps the time of the first review.
    const firstAt = async (revision: number) => (await owner.query<{ first_at: Date; created_at: Date }>(`SELECT first_at,created_at FROM faculty_group_review
      WHERE institution_id=$1 AND draft_id=$2 AND revision=$3 AND kind<>'comment'`, [f.institution, draft, revision])).rows[0];
    await changeFacultyGroup(reviewer, { operation: "review", draft, revision: 2, decision: "changes", comment: "Fictional: label the axes." });
    const before = await firstAt(2);
    await changeFacultyGroup(reviewer, { operation: "review", draft, revision: 2, decision: "approve" });
    const changed = await firstAt(2);
    assert.equal(changed.first_at.getTime(), before.first_at.getTime());
    assert.ok(changed.created_at.getTime() > before.created_at.getTime());

    // Abstract-only release: the abstract is required, the version is numbered and immutable, and asking again changes nothing.
    const release = (revision: number, kind?: string, abstract?: string) => ({ operation: "release", draft, revision, kind, abstract });
    await assert.rejects(async () => changeFacultyGroup(lead, release(2, "abstract")), (error: ZodError) => error.issues.some(issue => issue.message === "Write the abstract."));
    await assert.rejects(async () => changeFacultyGroup(lead, release(2, "summary", "x")), ZodError);
    await assert.rejects(async () => changeFacultyGroup(peer, release(2, "abstract", "Fictional abstract.")), /unavailable/);
    const abstract = "Fictional abstract: a four-element array improves gain.";
    assert.deepEqual(await changeFacultyGroup(lead, release(2, "abstract", abstract)), { id: draft, version: 1 });
    assert.deepEqual(await changeFacultyGroup(lead, release(2, "full")), { id: draft, version: 1, existing: true });
    const stored = (await owner.query("SELECT kind,abstract,body FROM faculty_group_release WHERE institution_id=$1 AND draft_id=$2", [f.institution, draft])).rows;
    assert.deepEqual(stored, [{ kind: "abstract", abstract, body: "Fictional draft two with setup." }]);
    await assert.rejects(async () => owner.query("UPDATE faculty_group_release SET kind='full',abstract=NULL WHERE institution_id=$1 AND draft_id=$2", [f.institution, draft]), /cannot be changed/);

    // A member who did not review sees the abstract only; the author, owner and reviewers keep the full text and files.
    await join(newcomer);
    const seen = async (scope: Scope) => (await groupDetail(scope, group))?.drafts.find(d => d.id === draft);
    const outside = await seen(newcomer);
    assert.deepEqual([outside?.restricted, outside?.body, outside?.attachment, outside?.reviews], [true, null, null, []]);
    assert.deepEqual(outside?.releases.map(r => [r.version, r.kind, r.abstract, r.body, r.attachment]), [[1, "abstract", abstract, null, null]]);
    for (const id of Object.values(byRevision)) assert.equal(await groupAttachment(newcomer, id), null);
    assert.equal((await groupAttachment(newcomer, postFile.id))?.filename, "reading-list.txt");
    await assert.rejects(async () => changeFacultyGroup(newcomer, { operation: "review", draft, revision: 2, decision: "approve" }), /unavailable/);
    for (const scope of [lead, peer, reviewer]) {
      const inside = await seen(scope);
      assert.deepEqual([inside?.body, inside?.releases[0].body, inside?.releases[0].attachment?.filename], ["Fictional draft two with setup.", "Fictional draft two with setup.", "setup.txt"]);
      assert.ok(inside?.reviews.length);
      assert.equal((await groupAttachment(scope, byRevision[2]))?.bytes.toString(), "Fictional setup");
    }

    // A later full release opens that version and its file to every member; earlier text stays with the circle.
    await changeFacultyGroup(peer, { operation: "revise", draft, body: "Fictional draft three." }, text("final.txt", "Fictional final"));
    await changeFacultyGroup(reviewer, { operation: "review", draft, revision: 3, decision: "approve" });
    assert.deepEqual(await changeFacultyGroup(lead, release(3)), { id: draft, version: 2 });
    const opened = await seen(newcomer);
    assert.deepEqual(opened?.releases.map(r => [r.version, r.kind, r.body, r.attachment?.filename ?? null]),
      [[2, "full", "Fictional draft three.", "final.txt"], [1, "abstract", null, null]]);
    assert.equal(opened?.body, null);
    const finalFile = (await files()).find(file => file.draft_id === draft && file.revision === 3)!.id;
    assert.equal((await groupAttachment(newcomer, finalFile))?.bytes.toString(), "Fictional final");
    assert.equal(await groupAttachment(newcomer, byRevision[2]), null);

    // Review turnaround, from recorded timestamps: draft one's three revisions got first reviews after 1, 3 and 10 hours.
    const setFirst = (revision: number, hoursAfter: number) => owner.query(`UPDATE faculty_group_review r SET first_at=v.created_at+$4*interval '1 hour'
      FROM faculty_group_draft_revision v WHERE r.institution_id=$1 AND r.draft_id=$2 AND r.revision=$3 AND (v.institution_id,v.draft_id,v.revision)=(r.institution_id,r.draft_id,r.revision)`,
    [f.institution, draft, revision, hoursAfter]);
    for (const [revision, after] of [[1, 1], [2, 3], [3, 10]]) await setFirst(revision, after);
    const waitingDraft = (await changeFacultyGroup(reviewer, { operation: "submit", group, title: "Fictional feed network", body: "Fictional feed draft." })).id;
    const metrics = await reviewTurnaround(lead, group);
    assert.deepEqual({ ...metrics?.overall, oldest_wait_seconds: undefined }, { requests: 4, reviewed: 3, waiting: 1, oldest_wait_seconds: undefined, median_seconds: hours(3) });
    assert.ok(metrics!.overall.oldest_wait_seconds! >= 0 && metrics!.overall.oldest_wait_seconds! < 300);
    const perDraft = Object.fromEntries(metrics!.drafts.map(d => [d.id, d]));
    assert.deepEqual([perDraft[draft].revision, perDraft[draft].requests, perDraft[draft].reviewed, perDraft[draft].waiting, perDraft[draft].oldest_wait_seconds,
      perDraft[draft].median_seconds, perDraft[draft].current_seconds, perDraft[draft].title], [3, 3, 3, 0, null, hours(3), hours(10), "Fictional array abstract"]);
    assert.deepEqual([perDraft[waitingDraft].waiting, perDraft[waitingDraft].median_seconds, perDraft[waitingDraft].current_seconds], [1, null, null]);

    // Department heads and the office see the group's numbers, never draft titles; nobody else sees the owner's view.
    for (const scope of [hod, office]) {
      const row = (await groupDirectory(scope)).find(g => g.id === group);
      assert.deepEqual([row?.turnaround.waiting, row?.turnaround.median_seconds, row?.turnaround.requests], [1, hours(3), 4]);
      assert.ok(!/array abstract|feed network|draft/i.test(JSON.stringify(row)));
      assert.equal(await reviewTurnaround(scope, group), null);
    }
    for (const scope of [peer, reviewer, newcomer, stranger, student, tenant, { ...lead, institution: f.otherInstitution }]) assert.equal(await reviewTurnaround(scope, group), null);
    assert.equal(await reviewTurnaround(lead, "not-a-uuid"), null);

    // The first review closes the wait.
    await changeFacultyGroup(newcomer, { operation: "review", draft: waitingDraft, revision: 1, decision: "comment", comment: "Fictional: looks fine." });
    const later = await reviewTurnaround(lead, group);
    assert.deepEqual([later?.overall.waiting, later?.overall.oldest_wait_seconds, later?.overall.reviewed], [0, null, 4]);

    // Audit is metadata only: actions and identifiers, never file names, bytes or text.
    const ids = [group, draft, waitingDraft, post, ...(await files()).map(file => file.id)];
    const { rows } = await owner.query<{ action: string; revision: number | null }>("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2) ORDER BY id",
      [f.institution, ids]);
    assert.equal(rows.filter(row => row.action === "faculty_group.attachment_added").length, 4);
    assert.deepEqual(rows.filter(row => row.action.startsWith("faculty_group.released")).map(row => [row.action, row.revision]),
      [["faculty_group.released_abstract", 1], ["faculty_group.released", 2]]);
    const { rows: [columns] } = await owner.query<{ names: string[] }>("SELECT array_agg(column_name::text) AS names FROM information_schema.columns WHERE table_name='audit_event'");
    assert.ok(!columns.names.some(name => /body|file|bytes|name|detail/.test(name)));
  } finally {
    if (group) {
      const args = [f.institution, group];
      const drafts = "SELECT id FROM faculty_group_draft WHERE institution_id=$1 AND group_id=$2";
      await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=$2 OR entity_id IN (${drafts})
        OR entity_id IN (SELECT id FROM faculty_group_post WHERE institution_id=$1 AND group_id=$2)
        OR entity_id IN (SELECT id FROM faculty_group_attachment WHERE institution_id=$1 AND group_id=$2))`, args);
      await owner.query("DELETE FROM faculty_group_attachment WHERE institution_id=$1 AND group_id=$2", args);
      for (const table of ["faculty_group_release", "faculty_group_review", "faculty_group_draft_revision"]) {
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND draft_id IN (${drafts})`, args);
      }
      for (const table of ["faculty_group_draft", "faculty_group_post", "faculty_group_member"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND group_id=$2`, args);
      await owner.query("DELETE FROM faculty_group WHERE institution_id=$1 AND id=$2", args);
    }
    await owner.query("DELETE FROM audit_event WHERE actor_id=ANY($1) OR subject_id=ANY($1)", [temps]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, temps]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [temps]);
  }
});
