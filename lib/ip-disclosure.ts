import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// CR-035: an invention disclosure is private to its inventors and, once filed, to the principal, who is the only
// reviewer (lib/delegation.ts has no intellectual-property duty to lend). There is no public view. Every time the
// principal's workspace loads a disclosure, an audit event records that read.

export const disclosureLabel: Record<string, string> = {
  draft: "Draft", filed: "Filed for review", under_review: "Under review", returned: "Returned for more information",
  protect: "Recommended for protection", release: "Released to the inventors", withdrawn: "Withdrawn",
};
const editable = ["draft", "returned"];
const reviewable = ["filed", "under_review"];

export type Inventor = { account_id: string; name: string; filer: boolean; accepted: boolean };
export type Disclosure = {
  id: string; title: string; description: string | null; prior_publication: boolean | null; publication_note: string | null;
  funding_source: string | null; state: string; revision: number; filed_at: Date | null; assessment: string | null;
  filer_name: string; access: "filer" | "inventor" | "invited" | "reviewer"; inventors: Inventor[]; checks: string[];
};

/** Plain-language list of what a disclosure still needs before it can be filed. */
export function disclosureChecks(d: Pick<Disclosure, "prior_publication" | "publication_note" | "funding_source">, inventors: Inventor[]) {
  const missing: string[] = [];
  if (d.prior_publication === null) missing.push("Say whether the invention was already published, presented or shown in public.");
  else if (d.prior_publication && !d.publication_note) missing.push("Describe where and when it was published or shown.");
  if (!d.funding_source) missing.push("Name the funding source, or write “None”.");
  for (const person of inventors) if (!person.accepted) missing.push(`${person.name} has not accepted the co-inventor invitation yet.`);
  return missing;
}

const reviewer = `($3='principal' AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL))`;
const participant = `($3 IN ('student','faculty') AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL))`;

/** Disclosures this workspace may read. A reviewer read is audited per disclosure, in the same transaction as the read. */
export async function disclosures(scope: Scope, ids: string[] | null = null): Promise<Disclosure[]> {
  if (!["student", "faculty", "principal"].includes(scope.role) || ids?.length === 0) return Promise.resolve([]);
  return transaction(async client => {
    const { rows } = await client.query<Omit<Disclosure, "inventors" | "checks">>(`
      SELECT d.id,d.title,d.description,d.prior_publication,d.publication_note,d.funding_source,d.state,d.revision,d.filed_at,d.assessment,
        ${studentName("$1", "f.id", "f.name")} AS filer_name,
        CASE WHEN me.account_id IS NULL THEN 'reviewer' WHEN me.accepted_at IS NULL THEN 'invited' WHEN d.filed_by=$2 THEN 'filer' ELSE 'inventor' END AS access
      FROM ip_disclosure d JOIN "user" f ON f.id=d.filed_by
      LEFT JOIN ip_inventor me ON (me.institution_id,me.disclosure_id)=(d.institution_id,d.id) AND me.account_id=$2
        AND me.ended_at IS NULL AND me.declined_at IS NULL AND $3 IN ('student','faculty')
      WHERE d.institution_id=$1 AND ($4::uuid[] IS NULL OR d.id=ANY($4::uuid[]))
        AND ((me.account_id IS NOT NULL AND ${participant})
          OR (me.account_id IS NULL AND ${reviewer} AND d.state NOT IN ('draft','withdrawn')
            AND NOT EXISTS (SELECT 1 FROM ip_inventor c WHERE (c.institution_id,c.disclosure_id)=(d.institution_id,d.id) AND c.account_id=$2
              AND c.ended_at IS NULL AND c.declined_at IS NULL)))
      ORDER BY (d.state IN ('filed','under_review')) DESC,coalesce(d.filed_at,d.created_at) DESC,d.id LIMIT 50`,
    [scope.institution, scope.account, scope.role, ids]);
    if (!rows.length) return [];
    const { rows: people } = await client.query<Inventor & { disclosure_id: string }>(`SELECT i.disclosure_id,i.account_id,${studentName("$1", "u.id", "u.name")} AS name,
        i.account_id=d.filed_by AS filer,i.accepted_at IS NOT NULL AS accepted
      FROM ip_inventor i JOIN ip_disclosure d ON (d.institution_id,d.id)=(i.institution_id,i.disclosure_id) JOIN "user" u ON u.id=i.account_id
      WHERE i.institution_id=$1 AND i.disclosure_id=ANY($2::uuid[]) AND i.ended_at IS NULL AND i.declined_at IS NULL
      ORDER BY (i.account_id=d.filed_by) DESC,i.invited_at,name`, [scope.institution, rows.map(row => row.id)]);
    for (const row of rows) if (row.access === "reviewer") await audit(client, scope, row.id, "ip.disclosure_read", row.revision);
    return rows.map(row => {
      const inventors = people.filter(p => p.disclosure_id === row.id).map(p => ({ account_id: p.account_id, name: p.name, filer: p.filer, accepted: p.accepted }));
      if (row.access === "invited") return { ...row, description: null, prior_publication: null, publication_note: null, funding_source: null,
        assessment: null, inventors: inventors.filter(p => p.filer), checks: [] };
      return { ...row, inventors, checks: editable.includes(row.state) ? disclosureChecks(row, inventors) : [] };
    });
  });
}

const id = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.preprocess(value => typeof value === "string" && value.trim() === "" ? null : value ?? null,
  z.string().trim().min(1).max(max).nullable());
const answer = z.preprocess(value => value === "yes" || value === true ? true : value === "no" || value === false ? false
  : value === "" || value === null || value === undefined ? null : value, z.boolean().nullable());
const revision = z.coerce.number().int().min(1).max(1_000_000);
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), title: text(160), description: text(5000) }),
  z.object({ operation: z.literal("edit"), disclosure: id, revision, title: text(160), description: text(5000), prior_publication: answer,
    publication_note: optionalText(1000), funding_source: optionalText(300) }),
  z.object({ operation: z.literal("invite"), disclosure: id, email: z.email().max(254) }),
  z.object({ operation: z.literal("respond"), disclosure: id, accept: z.preprocess(value => value === "on" || value === "true" || value === true, z.boolean()) }),
  z.object({ operation: z.literal("remove"), disclosure: id, account: z.string().min(1).max(100) }),
  z.object({ operation: z.literal("leave"), disclosure: id }),
  z.object({ operation: z.literal("file"), disclosure: id, revision }),
  z.object({ operation: z.literal("withdraw"), disclosure: id }),
  z.object({ operation: z.literal("review"), disclosure: id, revision }),
  z.object({ operation: z.literal("decide"), disclosure: id, revision, decision: z.enum(["protect", "release", "returned"]), assessment: text(3000) }),
]);
export type DisclosureChange = z.input<typeof input>;
const unavailable = () => new WorkflowError("This disclosure action is unavailable.");
const stale = () => new WorkflowError("This disclosure changed since you opened it. Refresh and try again.");

async function inventorRows(client: PoolClient, scope: Scope, disclosure: string, filer: string) {
  return (await client.query<Inventor>(`SELECT i.account_id,${studentName("$1", "u.id", "u.name")} AS name,i.account_id=$3 AS filer,i.accepted_at IS NOT NULL AS accepted
    FROM ip_inventor i JOIN "user" u ON u.id=i.account_id
    WHERE i.institution_id=$1 AND i.disclosure_id=$2 AND i.ended_at IS NULL AND i.declined_at IS NULL`, [scope.institution, disclosure, filer])).rows;
}

export async function changeDisclosure(scope: Scope, raw: unknown) {
  const change = input.parse(raw);
  const asReviewer = change.operation === "review" || change.operation === "decide";
  if (asReviewer ? scope.role !== "principal" : !["student", "faculty"].includes(scope.role)) throw unavailable();
  return transaction(async client => {
    const held = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role]);
    if (!held.rowCount) throw unavailable();
    if (change.operation === "create") {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO ip_disclosure (institution_id,filed_by,title,description)
        VALUES ($1,$2,$3,$4) RETURNING id`, [scope.institution, scope.account, change.title, change.description]);
      await client.query(`INSERT INTO ip_inventor (institution_id,disclosure_id,account_id,invited_by,accepted_at) VALUES ($1,$2,$3,$3,clock_timestamp())`,
        [scope.institution, row.id, scope.account]);
      await audit(client, scope, row.id, "ip.disclosure_created", 1);
      return row.id;
    }
    const key = [scope.institution, change.disclosure];
    const { rows: [d] } = await client.query<{ filed_by: string; state: string; revision: number; prior_publication: boolean | null;
      publication_note: string | null; funding_source: string | null; accepted: boolean | null }>(`SELECT d.filed_by,d.state,d.revision,
        d.prior_publication,d.publication_note,d.funding_source,
        (SELECT i.accepted_at IS NOT NULL FROM ip_inventor i WHERE (i.institution_id,i.disclosure_id)=(d.institution_id,d.id) AND i.account_id=$3
          AND i.ended_at IS NULL AND i.declined_at IS NULL) AS accepted
      FROM ip_disclosure d WHERE d.institution_id=$1 AND d.id=$2 FOR UPDATE OF d`, [...key, scope.account]);
    if (!d) throw unavailable();
    const bump = (action: string, subject?: string) => audit(client, scope, change.disclosure, action, d.revision + 1, subject);

    if (asReviewer) {
      if (d.accepted !== null || d.state === "draft" || d.state === "withdrawn") throw unavailable();
      if (d.revision !== change.revision) throw stale();
      if (!reviewable.includes(d.state)) throw new WorkflowError("This disclosure already has a decision.");
      if (change.operation === "review") {
        if (d.state !== "filed") throw new WorkflowError("This disclosure is already under review.");
        await client.query("UPDATE ip_disclosure SET state='under_review',revision=revision+1 WHERE institution_id=$1 AND id=$2", key);
        await bump("ip.review_started");
      } else {
        await client.query(`UPDATE ip_disclosure SET state=$3,assessment=$4,decided_by=$5,decided_at=clock_timestamp(),revision=revision+1
          WHERE institution_id=$1 AND id=$2`, [...key, change.decision, change.assessment, scope.account]);
        await bump(`ip.decision_${change.decision}`);
      }
      return change.disclosure;
    }

    if (d.accepted === null) throw unavailable();
    if (change.operation === "respond") {
      if (d.accepted) throw new WorkflowError("You already answered this invitation.");
      if (d.state === "withdrawn") throw unavailable();
      await client.query(`UPDATE ip_inventor SET ${change.accept ? "accepted_at" : "declined_at"}=clock_timestamp()
        WHERE institution_id=$1 AND disclosure_id=$2 AND account_id=$3`, [...key, scope.account]);
      await audit(client, scope, change.disclosure, change.accept ? "ip.invitation_accepted" : "ip.invitation_declined");
      return change.disclosure;
    }
    if (!d.accepted) throw unavailable();
    if (change.operation === "leave") {
      if (d.filed_by === scope.account) throw new WorkflowError("The inventor who started the disclosure cannot leave it; withdraw it instead.");
      if (!editable.includes(d.state)) throw new WorkflowError("Inventors can change only while the disclosure is a draft or returned.");
      await client.query(`UPDATE ip_inventor SET ended_at=clock_timestamp() WHERE institution_id=$1 AND disclosure_id=$2 AND account_id=$3`, [...key, scope.account]);
      await audit(client, scope, change.disclosure, "ip.inventor_left");
      return change.disclosure;
    }
    if (d.filed_by !== scope.account) throw unavailable();
    if (change.operation === "withdraw") {
      if (["protect", "release", "withdrawn"].includes(d.state)) throw new WorkflowError("This disclosure is already closed.");
      await client.query("UPDATE ip_disclosure SET state='withdrawn',revision=revision+1 WHERE institution_id=$1 AND id=$2", key);
      await bump("ip.disclosure_withdrawn");
      return change.disclosure;
    }
    if (!editable.includes(d.state)) throw new WorkflowError("This disclosure can be changed only while it is a draft or returned.");
    if (change.operation === "edit") {
      if (d.revision !== change.revision) throw stale();
      await client.query(`UPDATE ip_disclosure SET title=$3,description=$4,prior_publication=$5,publication_note=$6,funding_source=$7,revision=revision+1
        WHERE institution_id=$1 AND id=$2`, [...key, change.title, change.description, change.prior_publication,
        change.prior_publication ? change.publication_note : null, change.funding_source]);
      await bump("ip.disclosure_updated");
    } else if (change.operation === "invite") {
      const { rows: [target] } = await client.query<{ id: string }>(`SELECT u.id FROM "user" u WHERE lower(u.email)=lower($2)
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=u.id AND m.role IN ('student','faculty') AND m.ended_at IS NULL)`,
      [scope.institution, change.email]);
      if (!target) throw new WorkflowError("No current student or teacher at your college uses that email.");
      if (target.id === scope.account) throw new WorkflowError("You are already an inventor on this disclosure.");
      const { rows: [count] } = await client.query<{ n: number; already: boolean }>(`SELECT count(*)::int AS n,bool_or(account_id=$3) AS already
        FROM ip_inventor WHERE institution_id=$1 AND disclosure_id=$2 AND ended_at IS NULL AND declined_at IS NULL`, [...key, target.id]);
      if (count.already) throw new WorkflowError("That person is already an inventor on this disclosure.");
      if (count.n >= 10) throw new WorkflowError("A disclosure can name at most 10 inventors.");
      await client.query(`INSERT INTO ip_inventor (institution_id,disclosure_id,account_id,invited_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id,disclosure_id,account_id) DO UPDATE SET invited_by=$4,invited_at=clock_timestamp(),accepted_at=NULL,declined_at=NULL,ended_at=NULL`,
      [...key, target.id, scope.account]);
      await audit(client, scope, change.disclosure, "ip.inventor_invited", undefined, target.id);
    } else if (change.operation === "remove") {
      if (change.account === scope.account) throw new WorkflowError("You cannot remove yourself; withdraw the disclosure instead.");
      const removed = await client.query(`UPDATE ip_inventor SET ended_at=clock_timestamp()
        WHERE institution_id=$1 AND disclosure_id=$2 AND account_id=$3 AND ended_at IS NULL AND declined_at IS NULL`, [...key, change.account]);
      if (!removed.rowCount) throw unavailable();
      await audit(client, scope, change.disclosure, "ip.inventor_removed", undefined, change.account);
    } else {
      if (d.revision !== change.revision) throw stale();
      const missing = disclosureChecks(d, await inventorRows(client, scope, change.disclosure, d.filed_by));
      if (missing.length) throw new WorkflowError(`Complete the disclosure first: ${missing[0]}`);
      await client.query(`UPDATE ip_disclosure SET state='filed',filed_at=clock_timestamp(),revision=revision+1
        WHERE institution_id=$1 AND id=$2`, key);
      await bump("ip.disclosure_filed");
    }
    return change.disclosure;
  });
}
