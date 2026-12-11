import { db } from "./db";
import type { Scope } from "./scope";

// Design Bible row 73 (scoped CR dashboard): the signed-in student's own current representative terms. A term is recorded for
// the whole college or for one department (student_representative.department_id); there is no class or section on a term, so
// a class-level view cannot be scoped honestly. The issues shown beside it are the representation cases every current student
// can already read on /cases.
export type MyTerm = { id: string; position: string; department: string | null; basis: "elected" | "appointed"; started_at: Date };

export async function myRepresentativeTerms(scope: Scope): Promise<MyTerm[]> {
  if (scope.role !== "student") return [];
  return (await db.query<MyTerm>(`SELECT r.id,r.position,d.name AS department,r.basis,r.started_at FROM student_representative r
    LEFT JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id)
    WHERE r.institution_id=$1 AND r.student_id=$2 AND r.ended_at IS NULL
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY r.started_at`, [scope.institution, scope.account])).rows;
}
