import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// FC-022: department publication library with provenance and deterministic citations. Faculty add publications to a
// department they currently teach in (department heads to their own department); each entry records who added it,
// where it came from and when. Search reads only this library: own departments plus entries shared with the
// institution. This module never contacts anything outside the college; the optional external index is a separate,
// switched-off-by-default adapter (lib/literature-index.ts) whose records a teacher may save here with their provenance.
export const publicationKinds = { article: "Journal article", conference: "Conference paper", book: "Book", chapter: "Book chapter", report: "Report" } as const;
export const accessLabels = { open: "Open access", library: "Through the college library", author: "Copy from the author" } as const;
export const sourceLabels = { publisher: "the publisher’s page", repository: "an open repository", author: "the author", library: "the library catalogue", department: "department records", index: "an external index" } as const;
/** Sources a teacher may name when adding by hand; "index" is set only when saving a record from the external index. */
export const manualSources = ["publisher", "repository", "author", "library", "department"] as const;
export const sharingLabels = { department: "This department only", institution: "Everyone teaching in the college" } as const;
type Kind = keyof typeof publicationKinds;

const unavailable = () => new WorkflowError("This publication action is unavailable in your department.");
const member = (role: string) => `EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=${role} AND me.ended_at IS NULL)`;
// Departments the caller may add to and read in full ($1 institution, $2 account, $3 role).
const ownDepartments = `SELECT c.department_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE $3='faculty' AND r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL AND ${member("'faculty'")}
  UNION SELECT department_id FROM membership WHERE $3='hod' AND institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL`;
const readers = ["faculty", "hod", "principal"];
/** SQL: departments the caller may add publications to ($1 institution, $2 account, $3 role). */
export const publicationOwnDepartments = ownDepartments;

export type Author = { family: string; given: string };

/** "Family, Given" or "Given Family", one per line or separated by semicolons. */
export function parseAuthors(text: string): Author[] {
  return text.split(/[;\n]/).map(part => part.trim().replace(/\s+/g, " ")).filter(Boolean).map(part => {
    if (part.includes(",")) {
      const [family, ...rest] = part.split(",");
      return { family: family.trim(), given: rest.join(" ").trim() };
    }
    const words = part.split(" ");
    return { family: words.pop()!, given: words.join(" ") };
  });
}

const doiPattern = /^10\.\d{4,9}\/\S+$/;
/** A DOI (bare, doi:, or a doi.org link) or an https link. */
export function parseIdentifier(raw: string): { doi: string | null; url: string | null } | null {
  const text = raw.trim();
  const doi = text.replace(/^(doi:\s*|https:\/\/(dx\.)?doi\.org\/)/i, "");
  if (doiPattern.test(doi) && doi.length <= 200) return { doi, url: null };
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".") || text.length > 500) return null;
    return { doi: null, url: url.toString() };
  } catch { return null; }
}

const optional = (max: number) => z.string().trim().max(max).transform(value => value || null).nullable().optional();
const addInput = z.object({
  department: z.uuid(),
  kind: z.enum(Object.keys(publicationKinds) as [Kind, ...Kind[]]),
  title: z.string().trim().min(1, "Enter the title.").max(300),
  authors: z.string().trim().min(1, "Enter at least one author.").max(3000).transform(parseAuthors)
    .refine(list => list.length >= 1 && list.length <= 30, "Enter between 1 and 30 authors.")
    .refine(list => list.every(a => a.family.length >= 1 && a.family.length <= 80 && a.given.length <= 80 && !/[<>{}]/.test(a.family + a.given)), "Write each author as Family name, Given names."),
  year: z.coerce.number().int().min(1900, "Enter a year from 1900.").max(2100, "Enter a year up to 2100."),
  venue: z.string().trim().min(1, "Enter the journal, conference or publisher.").max(300),
  volume: optional(20), issue: optional(20),
  pages: optional(17).refine(v => !v || /^[0-9A-Za-z]{1,8}([–-][0-9A-Za-z]{1,8})?$/.test(v), "Write pages as 12 or 12-19.")
    .transform(v => v ? v.replace("-", "–") : null),
  identifier: z.string().trim().min(1, "Enter a DOI or an https link.").max(500).transform((value, ctx) => {
    const parsed = parseIdentifier(value);
    if (!parsed) { ctx.addIssue({ code: "custom", message: "Enter a DOI such as 10.1000/xyz123 or a link starting with https://." }); return z.NEVER; }
    return parsed;
  }),
  access: z.enum(["open", "library", "author"]),
  sharing: z.enum(["department", "institution"]),
  source: z.enum(manualSources),
  sourceNote: optional(300),
}).strict();

/** Adds a publication. The same DOI (or link) twice in one department returns the existing entry. */
export async function addPublication(scope: Scope, raw: unknown) {
  const input = addInput.parse(raw);
  if (scope.role !== "faculty" && scope.role !== "hod") throw unavailable();
  return transaction(async client => {
    const allowed = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL
      AND $4::uuid IN (${ownDepartments}) FOR SHARE`, [scope.institution, scope.account, scope.role, input.department]);
    if (!allowed.rowCount) throw unavailable();
    const authorText = input.authors.map(a => `${a.given} ${a.family}`.trim()).join("; ").toLowerCase();
    const { rows: [saved] } = await client.query<{ id: string }>(`INSERT INTO publication (institution_id,department_id,kind,title,authors,author_text,year,venue,
        volume,issue,pages,doi,url,access,sharing,source,source_note,added_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT DO NOTHING RETURNING id`,
    [scope.institution, input.department, input.kind, input.title, JSON.stringify(input.authors), authorText, input.year, input.venue,
      input.volume ?? null, input.issue ?? null, input.pages ?? null, input.identifier.doi, input.identifier.url, input.access, input.sharing,
      input.source, input.sourceNote ?? null, scope.account]);
    if (!saved) {
      const { rows: [existing] } = await client.query<{ id: string }>(`SELECT id FROM publication WHERE institution_id=$1 AND department_id=$2 AND removed_at IS NULL
        AND (lower(doi)=lower($3) OR (doi IS NULL AND $3::text IS NULL AND url=$4))`, [scope.institution, input.department, input.identifier.doi, input.identifier.url]);
      if (!existing) throw new WorkflowError("This publication could not be saved. Refresh and try again.");
      return { id: existing.id, created: false };
    }
    await audit(client, scope, saved.id, "publication.added");
    return { id: saved.id, created: true };
  });
}

/** The person who added it, or the head of its department, removes it from the library (the row stays for provenance). */
export async function removePublication(scope: Scope, raw: unknown) {
  const { publication } = z.object({ publication: z.uuid() }).strict().parse(raw);
  if (scope.role !== "faculty" && scope.role !== "hod") throw unavailable();
  return transaction(async client => {
    if (!(await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role])).rowCount) throw unavailable();
    const { rowCount } = await client.query(`UPDATE publication p SET removed_at=clock_timestamp(),removed_by=$2
      WHERE p.institution_id=$1 AND p.id=$4 AND p.removed_at IS NULL
        AND (($3='faculty' AND p.added_by=$2 AND p.department_id IN (${ownDepartments}))
          OR ($3='hod' AND p.department_id IN (${ownDepartments})))`, [scope.institution, scope.account, scope.role, publication]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, publication, "publication.removed");
  });
}

/** Departments the caller may add publications to. */
export async function publicationDepartments(scope: Scope) {
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1 AND d.id IN (${ownDepartments}) ORDER BY d.name`,
    [scope.institution, scope.account, scope.role])).rows;
}

const year = z.union([z.literal("").transform(() => undefined), z.coerce.number().int().min(1900).max(2100)]).optional();
export const searchInput = z.object({
  q: z.string().trim().max(120).optional(), author: z.string().trim().max(80).optional(), from: year, to: year,
}).strict().refine(s => !s.from || !s.to || s.from <= s.to, "The first year must not be after the last year.");

export type Publication = { id: string; kind: Kind; title: string; authors: Author[]; year: number; venue: string; volume: string | null; issue: string | null;
  pages: string | null; doi: string | null; url: string | null; access: keyof typeof accessLabels; sharing: keyof typeof sharingLabels;
  source: keyof typeof sourceLabels; source_note: string | null; department: string; added_by: string; added_on: string; own: boolean; removable: boolean;
  /** Set only for entries saved from an external index: which index, its record id and when it was retrieved. */
  index_provider: "openalex" | "fixture" | null; index_id: string | null; retrieved_on: string | null };

const like = (term: string) => `%${term.toLowerCase().replace(/[\\%_]/g, char => `\\${char}`)}%`;

/** Search the publications visible to the caller: own departments in full, other departments' institution-shared entries. */
export async function searchPublications(scope: Scope, raw: unknown) {
  const input = searchInput.parse(raw);
  if (!readers.includes(scope.role)) return [];
  const args: unknown[] = [scope.institution, scope.account, scope.role];
  const where: string[] = [];
  for (const term of (input.q ?? "").split(/\s+/).filter(Boolean).slice(0, 6)) {
    args.push(like(term));
    where.push(`(lower(p.title) LIKE $${args.length} OR lower(p.venue) LIKE $${args.length} OR p.author_text LIKE $${args.length} OR lower(coalesce(p.doi,'')) LIKE $${args.length})`);
  }
  if (input.author) { args.push(like(input.author.replace(/\s+/g, " "))); where.push(`p.author_text LIKE $${args.length}`); }
  if (input.from) { args.push(input.from); where.push(`p.year >= $${args.length}`); }
  if (input.to) { args.push(input.to); where.push(`p.year <= $${args.length}`); }
  return (await db.query<Publication>(`SELECT p.id,p.kind,p.title,p.authors,p.year::int AS year,p.venue,p.volume,p.issue,p.pages,p.doi,p.url,p.access,p.sharing,
      p.source,p.source_note,p.index_provider,p.index_id,to_char(p.retrieved_at AT TIME ZONE i.timezone,'DD Mon YYYY, FMHH12:MI AM') AS retrieved_on,
      d.name AS department,u.name AS added_by,to_char(p.added_at AT TIME ZONE i.timezone,'DD Mon YYYY') AS added_on,
      p.department_id IN (${ownDepartments}) AS own,
      (($3='faculty' AND p.added_by=$2) OR $3='hod') AND p.department_id IN (${ownDepartments}) AS removable
    FROM publication p JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id) JOIN "user" u ON u.id=p.added_by
    JOIN institution i ON i.id=p.institution_id
    WHERE p.institution_id=$1 AND p.removed_at IS NULL AND ${member("$3")}
      AND (p.sharing='institution' OR p.department_id IN (${ownDepartments}))
      ${where.map(w => `AND ${w}`).join(" ")}
    ORDER BY p.year DESC,lower(p.title),p.id LIMIT 50`, args)).rows;
}

// Citations. Plain text, built only from the stored fields, so the same entry always gives the same citation.
const initials = (given: string) => given.split(/\s+/).filter(Boolean)
  .map(part => part.split("-").filter(Boolean).map(piece => `${piece[0].toUpperCase()}.`).join("-")).join(" ");
const ieeeName = (a: Author) => a.given ? `${initials(a.given)} ${a.family}` : a.family;
const apaName = (a: Author) => a.given ? `${a.family}, ${initials(a.given)}` : a.family;
const closed = (text: string) => /[.?!]$/.test(text) ? text : `${text}.`;

type Citable = Pick<Publication, "kind" | "title" | "authors" | "year" | "venue" | "volume" | "issue" | "pages" | "doi" | "url">;

export function ieee(p: Citable) {
  const names = p.authors.map(ieeeName);
  const authors = names.length > 6 ? `${names[0]} et al.` : names.length === 1 ? names[0]
    : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
  const quoted = `“${p.title}${/[?!]$/.test(p.title) ? "" : ","}”`;
  const pages = p.pages ? `, ${p.pages.includes("–") ? "pp." : "p."} ${p.pages}` : "";
  const core = p.kind === "article" ? `${authors}, ${quoted} ${p.venue}${p.volume ? `, vol. ${p.volume}` : ""}${p.issue ? `, no. ${p.issue}` : ""}${pages}, ${p.year}`
    : p.kind === "conference" ? `${authors}, ${quoted} in ${/^proc/i.test(p.venue) ? "" : "Proc. "}${p.venue}, ${p.year}${pages}`
    : p.kind === "book" ? `${authors}, ${p.title}. ${p.venue}, ${p.year}`
    : p.kind === "chapter" ? `${authors}, ${quoted} in ${p.venue}, ${p.year}${pages}`
    : `${authors}, ${quoted} ${p.venue}, Tech. Rep., ${p.year}`;
  return p.doi ? `${core}, doi: ${p.doi}.` : `${closed(core)} [Online]. Available: ${p.url}`;
}

export function apa(p: Citable) {
  const names = p.authors.map(apaName);
  const authors = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]}, & ${names[1]}`
    : names.length <= 20 ? `${names.slice(0, -1).join(", ")}, & ${names.at(-1)}` : `${names.slice(0, 19).join(", ")}, . . . ${names.at(-1)}`;
  const pages = p.pages ? ` (${p.pages.includes("–") ? "pp." : "p."} ${p.pages})` : "";
  const where = p.kind === "article" ? `${p.venue}${p.volume ? `, ${p.volume}` : ""}${p.issue ? `(${p.issue})` : ""}${p.pages ? `, ${p.pages}` : ""}.`
    : p.kind === "conference" || p.kind === "chapter" ? `In ${p.venue}${pages}.` : closed(p.venue);
  const link = p.doi ? ` https://doi.org/${p.doi}` : p.url ? ` ${p.url}` : "";
  return `${closed(authors)} (${p.year}). ${closed(p.title)} ${where}${link}`;
}
