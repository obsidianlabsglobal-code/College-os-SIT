import { clubs, ownClubMemberships } from "./club-views";
import type { Scope } from "./scope";

// SL-004: academic societies are recognized CLUBVERSE clubs in the "Academic and research" category (subject communities and
// department associations). Discovery reads the existing CLUBVERSE readers; joining uses the CLUBVERSE join step.
export type AcademicSociety = { id: string; name: string; purpose: string; kind: string | null; joining: string; membership: string | null };
export async function academicSocieties(scope: Scope, search = ""): Promise<AcademicSociety[]> {
  if (scope.role !== "student" && scope.role !== "faculty") return [];
  const [{ recognized }, memberships] = await Promise.all([clubs(scope, search.slice(0, 120), "academic"), ownClubMemberships(scope)]);
  return recognized.filter(c => c.club_state === "active").map(c => ({ id: c.id, name: c.name, purpose: c.purpose, kind: c.template, joining: c.joining,
    membership: memberships.find(m => m.club_id === c.id)?.state ?? null }));
}
