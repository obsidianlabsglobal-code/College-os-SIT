import { db } from "./db";
import { sportProfiles, sportsOverview, type SportProfile, type Team } from "./sports";
import type { Scope } from "./scope";

// SL-002 "see sports specialization": a current student sees their own sport and position or event (SP-002), whether they
// share it or keep it private, next to the campus teams of that sport with their eligibility (SP-015) and trial state (SP-004).
// Nothing here writes; reading goes through sportProfiles and sportsOverview, which bind the institution and require a current
// membership in the caller's role, so another college's or a former student's profile never appears.
export type SpecializationTeam = Pick<Team, "id" | "name" | "sport" | "department" | "coach" | "trials_open" | "needs_enrolment" | "eligible" | "my_state" | "my_reason">;
export type Specialization = { profile: Pick<SportProfile, "sport" | "position" | "visible"> | null; teams: SpecializationTeam[] };

const same = (a: string, b: string) => a.trim().toLocaleLowerCase("en-IN") === b.trim().toLocaleLowerCase("en-IN");

/** The student's own profile and the internal teams of the same sport (case and spacing ignored), from rows already read. */
export function specializationFor(scope: Scope, profiles: SportProfile[], teams: Team[]): Specialization | null {
  if (scope.role !== "student") return null;
  const mine = profiles.find(p => p.student_id === scope.account);
  if (!mine) return { profile: null, teams: [] };
  return {
    profile: { sport: mine.sport, position: mine.position, visible: mine.visible },
    teams: teams.filter(t => !t.external && same(t.sport, mine.sport)).map(t => ({ id: t.id, name: t.name, sport: t.sport, department: t.department,
      coach: t.coach, trials_open: t.trials_open, needs_enrolment: t.needs_enrolment, eligible: t.eligible, my_state: t.my_state, my_reason: t.my_reason })),
  };
}

/** The caller's sports specialization; null for anyone who is not a current student of this institution. */
export async function mySportsSpecialization(scope: Scope): Promise<Specialization | null> {
  if (scope.role !== "student") return null;
  const { rowCount } = await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL",
    [scope.institution, scope.account]);
  if (!rowCount) return null;
  const [profiles, { teams }] = await Promise.all([sportProfiles(scope), sportsOverview(scope)]);
  return specializationFor(scope, profiles, teams);
}
