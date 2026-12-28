import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { mentoringLink } from "./mentor-discovery";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// CR-013: a student shares one saved résumé revision with a current mentor for review. The mentor sees only that copy,
// only while the mentoring link is current and the request is open, and leaves one comment the student then reads.
const currentStudent = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL";
const unavailable = () => new WorkflowError("This review request is unavailable.");
const command = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("resume-review-request"), reviewer: z.string().min(1).max(100) }),
  z.object({ operation: z.literal("resume-review-withdraw"), id: z.uuid() }),
  z.object({ operation: z.literal("resume-review-comment"), id: z.uuid(), comment: z.string().trim().min(1).max(3000) }),
]);

/** Current mentors the student can ask: an active mentor assignment or an accepted mentor contact request. */
export async function resumeReviewers(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT u.id,u.name FROM "user" u
    WHERE u.id IN (SELECT mentor_id FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL
        UNION SELECT faculty_id FROM mentor_contact_request WHERE institution_id=$1 AND student_id=$2 AND state='accepted')
      AND ${mentoringLink("u.id", "$2")} AND EXISTS (${currentStudent}) ORDER BY u.name,u.id`, [scope.institution, scope.account])).rows;
}

export type ResumeReview = { id: string; reviewer: string; revision: number; requested_at: Date; comment: string | null; reviewed_at: Date | null };
/** The student's own requests that were not withdrawn, newest first. */
export async function myResumeReviews(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<ResumeReview>(`SELECT r.id,u.name AS reviewer,r.revision,r.requested_at,r.comment,r.reviewed_at FROM resume_review r
    JOIN "user" u ON u.id=r.reviewer_id WHERE r.institution_id=$1 AND r.student_id=$2 AND r.withdrawn_at IS NULL AND EXISTS (${currentStudent})
    ORDER BY r.requested_at DESC,r.id LIMIT 10`, [scope.institution, scope.account])).rows;
}

export type ReviewRequest = { id: string; student: string; revision: number; body: string; requested_at: Date };
/** Open requests addressed to this faculty member by students they currently mentor. */
export async function resumeReviewQueue(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<ReviewRequest>(`SELECT r.id,${studentName("$1", "u.id", "u.name")} AS student,r.revision,r.body,r.requested_at FROM resume_review r JOIN "user" u ON u.id=r.student_id
    WHERE r.institution_id=$1 AND r.reviewer_id=$2 AND r.reviewed_at IS NULL AND r.withdrawn_at IS NULL AND ${mentoringLink("$2", "r.student_id")}
      AND EXISTS (SELECT 1 FROM membership s WHERE s.institution_id=$1 AND s.account_id=r.student_id AND s.role='student' AND s.ended_at IS NULL)
    ORDER BY r.requested_at,r.id LIMIT 50`, [scope.institution, scope.account])).rows;
}

export async function changeResumeReview(scope: Scope, raw: unknown) {
  const input = command.parse(raw);
  return transaction(async client => {
    let id: string | undefined;
    let subject: string | undefined;
    if (input.operation === "resume-review-comment") {
      if (scope.role !== "faculty") throw unavailable();
      const { rows: [row] } = await client.query<{ id: string; student_id: string }>(`UPDATE resume_review r SET comment=$4,reviewed_at=clock_timestamp()
        WHERE r.institution_id=$1 AND r.reviewer_id=$2 AND r.id=$3 AND r.reviewed_at IS NULL AND r.withdrawn_at IS NULL AND ${mentoringLink("$2", "r.student_id")}
          AND EXISTS (SELECT 1 FROM membership s WHERE s.institution_id=$1 AND s.account_id=r.student_id AND s.role='student' AND s.ended_at IS NULL)
        RETURNING r.id,r.student_id`, [scope.institution, scope.account, input.id, input.comment]);
      if (!row) throw unavailable();
      id = row.id; subject = row.student_id;
    } else {
      if (scope.role !== "student") throw unavailable();
      const owner = [scope.institution, scope.account];
      if (!(await client.query(currentStudent + " FOR SHARE", owner)).rowCount) throw unavailable();
      if (input.operation === "resume-review-request") {
        const { rows: [draft] } = await client.query<{ body: string; revision: number }>(
          "SELECT body,revision FROM resume_draft WHERE institution_id=$1 AND student_id=$2 FOR SHARE", owner);
        if (!draft) throw new WorkflowError("Save your résumé draft before asking for a review.");
        if (!(await client.query(`SELECT 1 WHERE ${mentoringLink("$3", "$2")}`, [...owner, input.reviewer])).rowCount)
          throw new WorkflowError("Choose one of your current mentors.");
        const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO resume_review (institution_id,student_id,reviewer_id,revision,body)
          VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`, [...owner, input.reviewer, draft.revision, draft.body]);
        if (!row) throw new WorkflowError("You already have a review waiting. Withdraw it to ask again.");
        id = row.id; subject = input.reviewer;
      } else {
        id = (await client.query<{ id: string }>(`UPDATE resume_review SET withdrawn_at=clock_timestamp()
          WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND reviewed_at IS NULL AND withdrawn_at IS NULL RETURNING id`,
        [...owner, input.id])).rows[0]?.id;
        if (!id) throw unavailable();
      }
    }
    await audit(client, scope, id, `career.${input.operation}`, undefined, subject);
  });
}
