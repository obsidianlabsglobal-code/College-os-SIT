import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

// Shared setup for the personal learning tool tests (concept maps, knowledge hub, suggestions, recovery).
export const i = fixtures.institution;
export const aliases = ["student", "outsider", "faculty", "replacement", "admin", "tenant", "hod"] as const;

export async function personas(owner: Pool) {
  const id = new Map<string, string>();
  for (const alias of aliases) id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  return (alias: (typeof aliases)[number], role: Scope["role"], institution: string = i): Scope => ({ institution, account: id.get(alias)!, role });
}

/** A fresh fictional section and offering of the seeded course, so roster changes never touch seeded rosters. */
export async function tempOffering(owner: Pool, members: [string, "student" | "faculty"][]) {
  const section = randomUUID(), offering = randomUUID();
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `Test section ${section.slice(0, 6)}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, fixtures.course, section, fixtures.term]);
  for (const [account, role] of members) await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,$4)", [i, offering, account, role]);
  return {
    offering,
    async end(account: string) { await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, offering, account]); },
    async drop() {
      await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id IN (SELECT id FROM course_resource WHERE institution_id=$1 AND offering_id=$2)", [i, offering]);
      await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
      await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
      await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, offering]);
      await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [i, section]);
    },
  };
}

/** Audit actions recorded for the given entities. */
export async function auditActions(owner: Pool, entities: string[]) {
  const { rows } = await owner.query<{ action: string }>("SELECT DISTINCT action FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]) ORDER BY action", [i, entities]);
  return rows.map(r => r.action);
}

/** An approved course outcome of the seeded course, with an unused code (other tests use their own codes). */
export async function approvedOutcome(owner: Pool, proposer: string, decider: string, statement: string) {
  const { rows } = await owner.query<{ code: string }>("SELECT code FROM course_outcome WHERE institution_id=$1 AND course_id=$2", [i, fixtures.course]);
  const used = new Set(rows.map(r => r.code));
  const free = Array.from({ length: 50 }, (_, n) => `CO${40 + n}`).filter(c => !used.has(c));
  const code = free[Math.floor(Math.random() * free.length)];
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO course_outcome (institution_id,course_id,code,statement,state,proposed_by,decided_by,reason)
    VALUES ($1,$2,$3,$4,'approved',$5,$6,'Fictional approval') RETURNING id`, [i, fixtures.course, code, statement, proposer, decider]);
  return { id: row.id, code };
}

/** A published assessment tagged with the outcome, and the student's published grade on it. */
export async function gradedAssessment(owner: Pool, offering: string, outcome: string, student: string, tagger: string, marks: number, max = 10) {
  const id = randomUUID();
  await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,$4,'Fictional',now()-interval '2 days',$5,now()-interval '5 days')`, [i, id, offering, `Recovery check ${id.slice(0, 6)}`, max]);
  const { rows: [s] } = await owner.query<{ id: string }>(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
    VALUES ($1,$2,$3,'Fictional',now()-interval '3 days',gen_random_uuid()) RETURNING id`, [i, id, student]);
  await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,$3,'Fictional',now())", [i, s.id, marks]);
  await owner.query("INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4)", [i, id, outcome, tagger]);
  return id;
}

/** Remove everything the recovery and suggestion tests create around outcomes, quizzes and assessments. */
export async function dropLearningRecords(owner: Pool, { outcomes = [], quizzes = [], assignments = [], students = [] }: { outcomes?: string[]; quizzes?: string[]; assignments?: string[]; students?: string[] }) {
  await owner.query("DELETE FROM learning_recovery_item WHERE institution_id=$1 AND recovery_id IN (SELECT id FROM learning_recovery WHERE institution_id=$1 AND student_id=ANY($2))", [i, students]);
  await owner.query("DELETE FROM learning_recovery WHERE institution_id=$1 AND student_id=ANY($2)", [i, students]);
  await owner.query("DELETE FROM recommendation_correction WHERE institution_id=$1 AND student_id=ANY($2)", [i, students]);
  await owner.query("DELETE FROM practice_quiz_outcome WHERE institution_id=$1 AND (quiz_id=ANY($2) OR course_outcome_id=ANY($3))", [i, quizzes, outcomes]);
  for (const table of ["quiz_attempt", "practice_question"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND quiz_id=ANY($2)`, [i, quizzes]);
  await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=ANY($2)", [i, quizzes]);
  await owner.query("DELETE FROM assessment_outcome WHERE institution_id=$1 AND (assignment_id=ANY($2) OR course_outcome_id=ANY($3))", [i, assignments, outcomes]);
  await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=ANY($2))", [i, assignments]);
  await owner.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=ANY($2)", [i, assignments]);
  await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2)", [i, assignments]);
  await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=ANY($2)", [i, outcomes]);
}
