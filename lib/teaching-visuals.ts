import { z } from "zod";
import { db } from "./db";
import { facultyReport } from "./exports";
import { ATTAIN_PERCENT, offeringAttainment } from "./outcomes";
import { rubric } from "./rubrics";
import type { Scope } from "./scope";

// Teaching visuals (Design Bible p17-18): read-only aggregates behind the rubric matrix, the outcome-evidence matrix and the
// teaching report preview. Each one reuses an existing, already-scoped query as its access check and never widens who sees what.

/** Rubric performance levels as shares of a criterion's points. Ranges are worked out per criterion from its own points. */
export const rubricLevels = [
  { key: "full", label: "Full marks" },
  { key: "strong", label: "Strong" },
  { key: "partial", label: "Partial" },
  { key: "low", label: "Needs work" },
] as const;
export type RubricLevel = (typeof rubricLevels)[number]["key"];

/** The points range of each level for a criterion worth `points`; null when the range is empty (small criteria). */
export function levelRanges(points: number): Record<RubricLevel, [number, number] | null> {
  const strong = Math.ceil(0.7 * points), partial = Math.ceil(0.4 * points);
  const range = (from: number, to: number): [number, number] | null => from <= to ? [from, to] : null;
  return { full: [points, points], strong: range(strong, points - 1), partial: range(partial, strong - 1), low: range(0, partial - 1) };
}

export function levelOf(score: number, points: number): RubricLevel {
  const ranges = levelRanges(points);
  return rubricLevels.find(l => { const r = ranges[l.key]; return r && score >= r[0] && score <= r[1]; })?.key ?? "low";
}

export type RubricMatrixRow = { id: string; name: string; descriptor: string; points: number; counts: Record<RubricLevel, number>; scored: number };
/** FC-010: criteria x levels. For the assignment's teacher, how many submissions sit at each level on their latest scored
 * revision (draft or published). Students and other roles get the plain criteria with no counts. */
export async function rubricMatrix(scope: Scope, assignment: string): Promise<RubricMatrixRow[]> {
  const criteria = await rubric(scope, assignment);
  const empty = () => ({ full: 0, strong: 0, partial: 0, low: 0 });
  const rows = criteria.map(c => ({ id: c.id, name: c.name, descriptor: c.descriptor, points: c.points, counts: empty(), scored: 0 }));
  if (!criteria.length || scope.role !== "faculty") return rows;
  const { rows: scores } = await db.query<{ criterion_id: string; points: number }>(`SELECT DISTINCT ON (cs.submission_id,cs.criterion_id) cs.criterion_id,cs.points
    FROM criterion_score cs JOIN submission s ON (s.institution_id,s.id)=(cs.institution_id,cs.submission_id)
    WHERE cs.institution_id=$1 AND s.assignment_id=$2 AND cs.criterion_id=ANY($3::uuid[])
    ORDER BY cs.submission_id,cs.criterion_id,cs.revision DESC`, [scope.institution, assignment, criteria.map(c => c.id)]);
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const s of scores) {
    const row = byId.get(s.criterion_id);
    if (!row) continue;
    row.counts[levelOf(s.points, row.points)] += 1;
    row.scored += 1;
  }
  return rows;
}

export type OutcomeEvidenceCell = { outcome_id: string; code: string; assignment_id: string; title: string; deadline: Date; max_marks: number; assessed: number; attained: number };
/** DH-013 / FC-014: course outcome x tagged assessment. Per cell, students with a published result and how many reached
 * ATTAIN_PERCENT of that assessment's marks. Same readers as offeringAttainment (its teachers, the course's HOD, the principal). */
export async function outcomeEvidenceMatrix(scope: Scope, offering: string): Promise<OutcomeEvidenceCell[] | null> {
  const id = z.uuid().parse(offering);
  if (!(await offeringAttainment(scope, id))) return null;
  return (await db.query<OutcomeEvidenceCell>(`SELECT k.id AS outcome_id,k.code,a.id AS assignment_id,a.title,a.deadline,a.max_marks,
      count(g.marks)::int AS assessed,count(g.marks) FILTER (WHERE g.marks >= a.max_marks*${ATTAIN_PERCENT}/100.0)::int AS attained
    FROM offering o JOIN course_outcome k ON k.institution_id=o.institution_id AND k.course_id=o.course_id AND k.state='approved'
    JOIN assessment_outcome t ON (t.institution_id,t.course_outcome_id)=(k.institution_id,k.id)
    JOIN assignment a ON (a.institution_id,a.id)=(t.institution_id,t.assignment_id) AND a.offering_id=o.id
    LEFT JOIN submission s ON (s.institution_id,s.assignment_id)=(a.institution_id,a.id)
    LEFT JOIN LATERAL (SELECT g.marks FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NOT NULL
      ORDER BY g.revision DESC LIMIT 1) g ON true
    WHERE o.institution_id=$1 AND o.id=$2
    GROUP BY k.id,k.code,a.id,a.title,a.deadline,a.max_marks ORDER BY k.code,a.deadline,a.id`, [scope.institution, id])).rows;
}

/** Splits RFC 4180 CSV (as written by lib/exports csv) back into rows of cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export type ReportPreview = { header: string[]; rows: string[][]; total: number };
/** FC-028: the first rows of the teacher's own teaching report, read from the very CSV the download returns. */
export async function teachingReportPreview(scope: Scope, limit = 5): Promise<ReportPreview | null> {
  const body = await facultyReport(scope);
  if (body === null) return null;
  const all = parseCsv(body);
  const blank = all.findIndex(r => r.length === 1 && r[0] === "");
  const [header = [], ...rows] = blank < 0 ? all : all.slice(0, blank);
  // The internal source reference column stays in the file but is not useful on screen.
  const keep = header.map((h, i) => h === "source" ? -1 : i).filter(i => i >= 0);
  return { header: keep.map(i => header[i]), rows: rows.slice(0, limit).map(r => keep.map(i => r[i] ?? "")), total: rows.length };
}
