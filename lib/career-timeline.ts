import { db } from "./db";
import type { Scope } from "./scope";

// Design Bible row 70 (skill timeline): when each of the student's own skill goals was added, when evidence was linked to it,
// and when that evidence went into their portfolio (portfolio_item.added_at). Dates come from the audit log of the student's own
// actions and from their own portfolio; nothing here certifies a skill. Same learner rule as lib/career-skills.ts (a current
// student with an active roster), checked by the caller through careerSkills() returning data.

export type SkillMoment = { target: string; skill: string; added_at: Date | null; linked_at: Date | null; evidence: string | null; evidence_added_at: Date | null };

export async function skillTimeline(scope: Scope): Promise<SkillMoment[]> {
  if (scope.role !== "student") return [];
  return (await db.query<SkillMoment>(`SELECT t.id AS target,t.skill,
      (SELECT min(e.occurred_at) FROM audit_event e WHERE e.institution_id=t.institution_id AND e.entity_id=t.id AND e.actor_id=t.student_id
        AND e.action='career.skill-add') AS added_at,
      (SELECT max(e.occurred_at) FROM audit_event e WHERE e.institution_id=t.institution_id AND e.entity_id=t.id AND e.actor_id=t.student_id
        AND e.action='career.skill-link') AS linked_at,
      ev.source AS evidence,p.added_at AS evidence_added_at
    FROM career_skill_target t
    LEFT JOIN career_skill_evidence ev ON (ev.institution_id,ev.student_id,ev.target_id)=(t.institution_id,t.student_id,t.id)
    LEFT JOIN portfolio_item p ON (p.institution_id,p.student_id,p.source,p.source_id)=(ev.institution_id,ev.student_id,ev.source,ev.source_id)
    WHERE t.institution_id=$1 AND t.student_id=$2
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY lower(t.skill),t.id LIMIT 30`, [scope.institution, scope.account])).rows;
}
