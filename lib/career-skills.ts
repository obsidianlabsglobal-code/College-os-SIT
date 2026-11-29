import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { portfolio, portfolioCandidates } from "./student-life";

const unavailable = () => new WorkflowError("This skill goal or evidence is unavailable.");
const learner = `SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2
  AND m.role='student' AND m.ended_at IS NULL AND EXISTS (
    SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    WHERE r.institution_id=m.institution_id AND r.account_id=m.account_id
      AND r.role='student' AND r.ended_at IS NULL AND d.active)`;

const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("skill-add"), skill: z.string().trim().min(1).max(100) }),
  z.object({ operation: z.literal("skill-remove"), target: z.uuid() }),
  z.object({ operation: z.literal("skill-link"), target: z.uuid(),
    source: z.enum(["certificate", "milestone", "result", "participation"]), sourceId: z.uuid() }),
]);

export function changeSkillTarget(scope: Scope, raw: unknown) {
  const item = input.parse(raw);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    const owner = [scope.institution, scope.account];
    if (!(await client.query(learner + " FOR UPDATE OF m", owner)).rowCount) throw unavailable();
    let target: string;
    if (item.operation === "skill-add") {
      const { rows: [added] } = await client.query<{ id: string }>(`INSERT INTO career_skill_target (institution_id,student_id,skill)
        SELECT $1,$2,$3 WHERE (SELECT count(*) FROM career_skill_target WHERE institution_id=$1 AND student_id=$2)<30
        ON CONFLICT DO NOTHING RETURNING id`, [...owner, item.skill]);
      if (!added) throw new WorkflowError("That skill is already in your list, or you have reached 30 skills.");
      target = added.id;
    } else {
      target = item.target;
      const key = [...owner, target];
      if (item.operation === "skill-remove") {
        if (!(await client.query("DELETE FROM career_skill_target WHERE institution_id=$1 AND student_id=$2 AND id=$3", key)).rowCount) throw unavailable();
      } else {
        const evidence = await portfolioCandidates(scope,scope.account,client);
        if (!evidence.some(row => row.included && row.source === item.source && row.source_id === item.sourceId)) throw unavailable();
        const saved = await client.query(`INSERT INTO career_skill_evidence (institution_id,student_id,target_id,source,source_id)
          SELECT institution_id,student_id,id,$4,$5 FROM career_skill_target
          WHERE institution_id=$1 AND student_id=$2 AND id=$3
            AND EXISTS (SELECT 1 FROM portfolio_item WHERE institution_id=$1 AND student_id=$2 AND source=$4 AND source_id=$5)
          ON CONFLICT (institution_id,student_id,target_id) DO UPDATE SET source=EXCLUDED.source,source_id=EXCLUDED.source_id`,
        [...key, item.source, item.sourceId]);
        if (!saved.rowCount) throw unavailable();
      }
    }
    await audit(client, scope, target, `career.${item.operation}`);
  });
}

export async function careerSkills(scope: Scope) {
  if (scope.role !== "student") return null;
  const owner = [scope.institution, scope.account];
  if (!(await db.query(learner, owner)).rowCount) return null;
  const [targets, evidence] = await Promise.all([
    db.query<{ id: string; skill: string; source: string | null; source_id: string | null }>(`SELECT t.id,t.skill,e.source,e.source_id
      FROM career_skill_target t LEFT JOIN career_skill_evidence e
        ON (e.institution_id,e.student_id,e.target_id)=(t.institution_id,t.student_id,t.id)
      WHERE t.institution_id=$1 AND t.student_id=$2 ORDER BY lower(t.skill),t.id LIMIT 30`, owner),
    portfolio(scope, scope.account),
  ]);
  const records = evidence ?? [];
  return { evidence: records, targets: targets.rows.map(target => ({
    id: target.id, skill: target.skill, evidence: records.find(row => row.source === target.source && row.source_id === target.source_id),
  })) };
}
