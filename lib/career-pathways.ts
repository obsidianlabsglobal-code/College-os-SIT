import { z } from "zod";
import { offerings } from "./assignments";
import { opportunities } from "./opportunities";
import { studentOpenings } from "./research-openings";
import type { Scope } from "./scope";
import { careerSkills } from "./career-skills";
import { mappedRecords } from "./career-skill-map";

/** CR-011 / CR-012: the evidence the student linked for the chosen goal, records the office mapped to that skill, and
 * literal text matches against live institutional data. No suitability score is inferred. */
export async function careerPathway(scope: Scope, selection: unknown) {
  const targetId = z.uuid().safeParse(selection);
  if (!targetId.success) return null;
  const skills = await careerSkills(scope);
  const goal = skills?.targets.find(target => target.id === targetId.data);
  if (!goal) return null;
  const [courses, openings, directory, mapped] = await Promise.all([
    offerings(scope),
    studentOpenings(scope, 1, goal.skill),
    opportunities(scope, {query:goal.skill,page:1}, true),
    mappedRecords(scope, goal.skill),
  ]);
  const match = goal.skill.toLowerCase();
  return {
    skill: goal.skill,
    evidence: goal.evidence ?? null,
    mapped,
    courses: courses.filter(course => course.course.toLowerCase().includes(match)).slice(0,5),
    openings: openings.slice(0,5),
    listings: directory.rows.slice(0,5),
  };
}
