import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { holderName, kindLabel, type CertificateKind } from "./certificates";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { viewerLocale } from "./locale-format";
import { onlyFor, stale } from "./workflow-error";

// CR-025: credential verification for certificates issued in NEXUS. The office enters the verification code and the
// details printed on a presented copy. Provenance checks are computed from the issue record: the issuing college, the
// office holder who issued it and the audit record of issue, the source records listed when it was drafted, the
// fingerprint of its text taken at issue, and the presented text. Anything that does not match is flagged. A person in
// the office then records an outcome with a note; "authentic" is refused while any check is flagged. For a certificate
// of another college only its public verification details are compared. A student sees each check of their own
// certificates (date and outcome) and whether its stored text is unchanged since issue.

const unavailable = stale;
const office = `EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)`;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => { const t = Date.parse(`${v}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v; }, "Enter a real date.");
const presented = z.object({
  code: z.string().trim().toUpperCase().regex(/^[0-9A-F]{12}$/, "Enter the twelve-character verification code."),
  holder: z.string().trim().min(1).max(120),
  issuer: z.string().trim().min(1).max(160),
  kind: z.enum(["bonafide", "attendance", "results"]).optional(),
  issuedOn: isoDate.optional(),
  text: z.string().max(20000).optional(),
  requestedBy: z.string().trim().max(200).optional(),
}).strict();
const recordInput = presented.extend({ outcome: z.enum(["authentic", "not_authentic", "needs_follow_up"]), note: z.string().trim().min(1).max(1000) }).strict();

export type CheckResult = "pass" | "fail" | "warn" | "not_checked";
export type ProvenanceCheck = { label: string; result: CheckResult; detail: string };
export const resultLabel: Record<CheckResult, string> = { pass: "Matches", fail: "Flagged", warn: "Note", not_checked: "Not checked" };
export const outcomeLabel = { authentic: "Authentic", not_authentic: "Not authentic", needs_follow_up: "Needs follow-up" } as const;
export type Outcome = keyof typeof outcomeLabel;

const same = (a: string, b: string) => a.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase() === b.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
const initials = (name: string) => name.trim().split(/\s+/).map(part => `${[...part][0]}.`).join(" ");
/** Text compared line by line, ignoring line endings and spaces at the ends of lines. */
const normalText = (value: string) => value.replace(/\r\n?/g, "\n").split("\n").map(line => line.trim()).join("\n").trim();
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const clean = (raw: unknown) => raw && typeof raw === "object"
  ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([, v]) => v !== "" && v !== undefined && v !== null)) : raw;
const dateText = (iso: string) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

type Query = Pick<PoolClient, "query">;
export type Provenance = { code: string; found: "here" | "other" | "none"; issuer: string | null; issuerInstitution: string | null;
  certificate: string | null; student: string | null; kind: CertificateKind | null; checks: ProvenanceCheck[]; failed: number };

async function provenance(query: Query, scope: Scope, input: z.infer<typeof presented>): Promise<Provenance> {
  const checks: ProvenanceCheck[] = [];
  const add = (label: string, result: CheckResult, detail: string) => checks.push({ label, result, detail });
  const { rows: [own] } = await query.query<{ id: string; kind: CertificateKind; body: string; sources: unknown[]; state: string; institution: string;
    holder: string; student_id: string; issued_on: string; revoked_on: string | null; current_hash: string; stored_hash: string | null; recorded: string | null;
    issuer_post: boolean; issue_audited: boolean }>(`SELECT k.id,k.kind,k.body,k.sources,k.state,i.name AS institution,${holderName} AS holder,k.student_id,
      to_char(k.issued_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS issued_on,to_char(k.revoked_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS revoked_on,
      encode(sha256(convert_to(k.body,'UTF8')),'hex') AS current_hash,f.sha256 AS stored_hash,f.recorded,
      EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=k.institution_id AND m.account_id=k.issued_by AND m.role='admin'
        AND (m.ended_at IS NULL OR m.ended_at > k.issued_at)) AS issuer_post,
      EXISTS (SELECT 1 FROM audit_event e WHERE e.institution_id=k.institution_id AND e.entity_id=k.id AND e.action='certificate.issued'
        AND e.actor_id=k.issued_by) AS issue_audited
    FROM certificate k JOIN institution i ON i.id=k.institution_id JOIN "user" u ON u.id=k.student_id
    LEFT JOIN certificate_fingerprint f ON (f.institution_id,f.certificate_id)=(k.institution_id,k.id)
    WHERE k.institution_id=$1 AND k.verification_code=$2 AND k.state IN ('issued','revoked')`, [scope.institution, input.code]);
  const compareCommon = (issuer: string, kind: CertificateKind, issuedOn: string, state: string, revokedOn: string | null) => {
    add("Status", state === "issued" ? "pass" : "fail", state === "issued" ? "Issued and not revoked." : `Revoked${revokedOn ? ` on ${dateText(revokedOn)}` : ""}.`);
    add("Issuing college", same(input.issuer, issuer) ? "pass" : "fail",
      same(input.issuer, issuer) ? `Issued by ${issuer}.` : `The copy names “${input.issuer}”, but this code was issued by ${issuer}.`);
    if (input.kind) add("Certificate type", input.kind === kind ? "pass" : "fail",
      input.kind === kind ? `${kindLabel[kind]}.` : `The copy says ${kindLabel[input.kind]}, but the record is ${kindLabel[kind]}.`);
    if (input.issuedOn) add("Issue date", input.issuedOn === issuedOn ? "pass" : "fail",
      input.issuedOn === issuedOn ? `Issued on ${dateText(issuedOn)}.` : `The copy says ${dateText(input.issuedOn)}, but it was issued on ${dateText(issuedOn)}.`);
  };
  if (own) {
    add("Code on record", "pass", `This code belongs to a certificate issued by ${own.institution}.`);
    compareCommon(own.institution, own.kind, own.issued_on, own.state, own.revoked_on);
    add("Holder", same(input.holder, own.holder) ? "pass" : "fail", same(input.holder, own.holder) ? "The name matches the record." : "The name on the copy differs from the record.");
    add("Issued by an office holder", own.issuer_post ? "pass" : "fail",
      own.issuer_post ? "The person who issued it held an office post at that time." : "The person recorded as issuing it did not hold an office post then.");
    add("Record of issue", own.issue_audited ? "pass" : "fail", own.issue_audited ? "The audit log records the issue by that person." : "No audit record shows this certificate being issued.");
    const sources = Array.isArray(own.sources) ? own.sources.length : 0;
    add("Evidence", sources ? "pass" : "warn", sources ? `Drafted from ${sources} source record${sources === 1 ? "" : "s"}.` : "It was drafted with no source records listed.");
    add("Text unchanged since issue", !own.stored_hash ? "not_checked" : own.stored_hash === own.current_hash ? "pass" : "fail",
      !own.stored_hash ? "No fingerprint of its text was recorded." : own.stored_hash === own.current_hash
        ? own.recorded === "backfilled" ? "Unchanged since its fingerprint was taken, which was after it was issued." : "The stored text is exactly as issued."
        : "The stored text has changed since it was issued.");
    if (input.text?.trim()) add("Presented text", normalText(input.text) === normalText(own.body) ? "pass" : "fail",
      normalText(input.text) === normalText(own.body) ? "The presented text matches the issued certificate." : "The presented text differs from the issued certificate.");
    else add("Presented text", "not_checked", "No text was entered from the copy.");
    return { code: input.code, found: "here", issuer: own.institution, issuerInstitution: scope.institution, certificate: own.id, student: own.student_id,
      kind: own.kind, checks, failed: checks.filter(c => c.result === "fail").length };
  }
  // Another college's certificate: only what its public verification page shows can be compared.
  const { rows: [other] } = await query.query<{ institution_id: string; institution: string; kind: CertificateKind; holder: string; issued_on: string; state: string; revoked_on: string | null }>(
    `SELECT k.institution_id,i.name AS institution,k.kind,regexp_replace(${holderName},'(\\S)\\S*','\\1.','g') AS holder,
      to_char(k.issued_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS issued_on,k.state,to_char(k.revoked_at AT TIME ZONE i.timezone,'YYYY-MM-DD') AS revoked_on
    FROM certificate k JOIN institution i ON i.id=k.institution_id JOIN "user" u ON u.id=k.student_id
    WHERE k.verification_code=$1 AND k.institution_id<>$2 AND k.state IN ('issued','revoked')`, [input.code, scope.institution]);
  if (other) {
    add("Code on record", "pass", `This code belongs to a certificate issued by another college in NEXUS, ${other.institution}.`);
    compareCommon(other.institution, other.kind, other.issued_on, other.state, other.revoked_on);
    add("Holder", same(initials(input.holder), other.holder) ? "pass" : "fail",
      same(initials(input.holder), other.holder) ? "The initials match; another college's records show initials only." : "The initials on the copy differ from the record.");
    add("Issue record and evidence", "not_checked", "Issued by another college: only its public verification details can be read here. Ask that college's office to check the rest.");
    return { code: input.code, found: "other", issuer: other.institution, issuerInstitution: other.institution_id, certificate: null, student: null,
      kind: other.kind, checks, failed: checks.filter(c => c.result === "fail").length };
  }
  add("Code on record", "fail", "No certificate in NEXUS has this code, so the issuer cannot be confirmed.");
  add("Issuing college", "not_checked", `The copy names “${input.issuer}”, which could not be checked.`);
  return { code: input.code, found: "none", issuer: null, issuerInstitution: null, certificate: null, student: null, kind: null, checks, failed: 1 };
}

/** The office's provenance checks for a presented credential. Read-only. */
export async function checkCredential(scope: Scope, raw: unknown) {
  const input = presented.parse(clean(raw));
  if (scope.role !== "admin") throw onlyFor("admin");
  const { rows: [ok] } = await db.query<{ ok: boolean }>(`SELECT ${office} AS ok`, [scope.institution, scope.account]);
  if (!ok.ok) throw unavailable();
  return provenance(db, scope, input);
}

/** Records the office's outcome. The checks are recomputed inside the transaction and stored with the outcome. */
export function recordCredentialCheck(scope: Scope, raw: unknown) {
  const input = recordInput.parse(clean(raw));
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    const result = await provenance(client, scope, input);
    if (input.outcome === "authentic" && result.failed)
      throw new WorkflowError("A credential with a flagged check cannot be recorded as authentic. Record it as not authentic or as needing follow-up.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO credential_check (institution_id,checked_by,code,certificate_id,issuer_institution_id,
        requested_by,presented_holder,presented_issuer,presented_kind,presented_issued_on,presented_text_sha256,checks,failed,outcome,note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [scope.institution, scope.account, input.code, result.certificate, result.issuerInstitution, input.requestedBy || null, input.holder, input.issuer,
      input.kind ?? null, input.issuedOn ?? null, input.text?.trim() ? sha(normalText(input.text)) : null, JSON.stringify(result.checks), result.failed,
      input.outcome, input.note]);
    await audit(client, scope, row.id, "credential.checked", undefined, result.student ?? undefined);
    return row.id;
  });
}

export type CredentialCheckRow = { id: string; code: string; holder: string; issuer: string; requested_by: string | null; outcome: Outcome; note: string;
  failed: number; checked_at: Date; checked_by: string; here: boolean; checks: ProvenanceCheck[] };
/** Recent checks recorded by this college's office, flagged ones first within the latest fifty. */
export async function credentialChecks(scope: Scope): Promise<CredentialCheckRow[]> {
  if (scope.role !== "admin") return [];
  return (await db.query<CredentialCheckRow>(`SELECT * FROM (SELECT c.id,c.code,c.presented_holder AS holder,c.presented_issuer AS issuer,c.requested_by,c.outcome,c.note,
      c.failed,c.checked_at,u.name AS checked_by,c.certificate_id IS NOT NULL AS here,c.checks
    FROM credential_check c JOIN "user" u ON u.id=c.checked_by WHERE c.institution_id=$1 AND ${office}
    ORDER BY c.checked_at DESC,c.id LIMIT 50) x ORDER BY (x.failed>0) DESC,x.checked_at DESC,x.id`, [scope.institution, scope.account])).rows;
}

export type CredentialStatus = { integrity: "unchanged" | "changed" | "not_recorded"; checks: number; latest: { outcome: Outcome; checked_at: Date } | null };
/** For a student's own issued or revoked certificates: whether the stored text is unchanged since issue, and the office's checks. */
export async function myCredentialStatus(scope: Scope): Promise<Map<string, CredentialStatus>> {
  if (scope.role !== "student") return new Map();
  const { rows } = await db.query<{ id: string; stored: string | null; current: string; checks: number; outcome: Outcome | null; checked_at: Date | null }>(`SELECT k.id,f.sha256 AS stored,
      encode(sha256(convert_to(k.body,'UTF8')),'hex') AS current,
      (SELECT count(*)::int FROM credential_check c WHERE (c.institution_id,c.certificate_id)=(k.institution_id,k.id)) AS checks,
      l.outcome,l.checked_at
    FROM certificate k LEFT JOIN certificate_fingerprint f ON (f.institution_id,f.certificate_id)=(k.institution_id,k.id)
    LEFT JOIN LATERAL (SELECT outcome,checked_at FROM credential_check c WHERE (c.institution_id,c.certificate_id)=(k.institution_id,k.id)
      ORDER BY checked_at DESC,id LIMIT 1) l ON true
    WHERE k.institution_id=$1 AND k.student_id=$2 AND k.state IN ('issued','revoked')
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL)`, [scope.institution, scope.account]);
  return new Map(rows.map(r => [r.id, { integrity: !r.stored ? "not_recorded" : r.stored === r.current ? "unchanged" : "changed", checks: r.checks,
    latest: r.outcome && r.checked_at ? { outcome: r.outcome, checked_at: r.checked_at } : null }]));
}
