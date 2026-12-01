import { z } from "zod";
import { offerings } from "../assignments";
import { notices } from "../connected";
import { courseResources, resourceFile } from "../course-delivery";
import { publishedPolicies } from "../policies";
import type { Scope } from "../scope";
import { viewerLocale } from "../locale-format";

// AI-011 context and knowledge. Retrieval over approved, access-checked sources only, each through the reader that
// already decides who may open it:
//   - policies: the latest principal-approved version the asker's role may read (publishedPolicies),
//   - notices: published notices addressed to the asker (notices, published filter),
//   - course materials: the latest published version of live materials on the asker's current courses (courseResources,
//     resourceFile); students and teachers only, because only they hold a course roster.
// Drafts, withdrawn materials, earlier versions and other people's records are never searched. Every passage is quoted
// sentences with a citation naming the source and its version. No embedding model is approved, so matching is by keywords.

export const retrievalNote = "Answers are found by matching the words of your question against approved sources. No embedding model is approved for this college, so AURA does not search by meaning.";

export type SourceKind = "policy" | "notice" | "material";
export type ApprovedPassage = { key: string; kind: SourceKind; title: string; lines: string[]; citation: string; href: string; score: number; text: string };

const STOP = new Set(["the", "and", "for", "with", "from", "into", "about", "that", "this", "your", "you", "are", "was", "what", "how", "why", "when",
  "who", "get", "can", "does", "did", "have", "has", "will", "which", "where", "there", "their", "them", "they", "our", "out", "any", "all", "not",
  "but", "please", "tell", "show", "need", "want", "explain", "process", "step", "steps"]);

/** Plain search terms of a question: lower case, three letters or more, common words removed. */
export function searchTerms(text: string) {
  return [...new Set(text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
    .filter(word => word.length > 2 && !STOP.has(word)))].slice(0, 20);
}
const sentencesOf = (body: string) => body.split(/(?<=[.!?])\s+|\n+/).map(part => part.trim()).filter(Boolean);
const hit = (term: string, text: string) => text.includes(term) || (term.length > 6 && text.includes(term.slice(0, 6)));

function passage(key: string, kind: SourceKind, title: string, body: string, citation: string, href: string, terms: string[]): ApprovedPassage | null {
  const sentences = sentencesOf(body);
  const lowerTitle = title.toLowerCase();
  const matched = sentences.filter(sentence => terms.some(term => hit(term, sentence.toLowerCase())));
  const titleHit = terms.some(term => hit(term, lowerTitle));
  const lines = matched.length ? matched : titleHit ? sentences.slice(0, 2) : [];
  if (!lines.length) return null;
  const haystack = `${lowerTitle} ${lines.join(" ").toLowerCase()}`;
  const score = terms.filter(term => hit(term, haystack)).length * 2 + (titleHit ? 1 : 0);
  return { key, kind, title, lines: lines.slice(0, 4).map(line => line.slice(0, 400)), citation, href, score, text: body.slice(0, 4000) };
}

const order: Record<SourceKind, number> = { policy: 0, notice: 1, material: 2 };

/** Approved passages that match the question, best first. Each source is read through its own access check. */
export async function approvedPassages(scope: Scope, question: string, options: { kinds?: SourceKind[]; limit?: number; timezone?: string } = {}) {
  const text = z.string().trim().min(2).max(500).parse(question);
  const terms = searchTerms(text);
  if (!terms.length) return [];
  const kinds = new Set(options.kinds ?? ["policy", "notice", "material"]);
  const zone = options.timezone ?? "Asia/Kolkata";
  const date = (value: Date) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: zone }).format(value);
  const found: ApprovedPassage[] = [];
  const [policies, published, courses] = await Promise.all([
    kinds.has("policy") ? publishedPolicies(scope) : [],
    kinds.has("notice") ? notices(scope, "published", 60) : [],
    kinds.has("material") && (scope.role === "student" || scope.role === "faculty") ? offerings(scope) : [],
  ]);
  for (const policy of policies) {
    const item = passage(`policy-${policy.id}-${policy.version}`, "policy", policy.title, policy.body,
      `${policy.title}, version ${policy.version}, approved ${date(policy.approved_at)}`, "/policies", terms);
    if (item) found.push(item);
  }
  for (const notice of published) {
    if (!notice.published_at) continue;
    const item = passage(`notice-${notice.id}`, "notice", notice.title, notice.body, `Notice “${notice.title}”, published ${date(notice.published_at)}`, "/notices", terms);
    if (item) found.push(item);
  }
  if (courses.length) {
    const lists = await Promise.all(courses.slice(0, 8).map(async course => ({ course, materials: await courseResources(scope, course.id) })));
    const candidates = lists.flatMap(({ course, materials }) => materials.map(material => ({ course, material })))
      .sort((a, b) => Number(terms.some(t => hit(t, `${b.material.title} ${b.material.note ?? ""}`.toLowerCase()))) - Number(terms.some(t => hit(t, `${a.material.title} ${a.material.note ?? ""}`.toLowerCase()))))
      .slice(0, 15);
    const files = await Promise.all(candidates.map(({ material }) => resourceFile(scope, material.id)));
    candidates.forEach(({ course, material }, index) => {
      const file = files[index];
      const body = [material.note ?? "", file && /^text\//.test(file.mime) ? file.bytes.toString("utf8").slice(0, 20000) : ""].filter(Boolean).join("\n");
      const item = passage(`material-${material.id}-${material.version}`, "material", material.title, body || material.title,
        `${course.course} course material “${material.title}”, version ${material.version}`, `/courses/${course.id}`, terms);
      if (item) found.push(item);
    });
  }
  return found.sort((a, b) => b.score - a.score || order[a.kind] - order[b.kind] || a.title.localeCompare(b.title)).slice(0, options.limit ?? 6);
}
