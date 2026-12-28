import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// SP-002: a current student controls their sporting profile. They choose the audience (their team-mates and coach, or
// everyone currently at their college), whether their position appears, and which of their officially verified results
// appear. Readers only ever receive the items the player chose; sharing can be switched off at any time.
const unavailable = stale;
const text = (max: number) => z.string().trim().min(1).max(max);

const profileInput = z.object({
  sport: text(60), position: text(100), visible: z.boolean(),
  audience: z.enum(["team", "college"]).optional(), showPosition: z.boolean().optional(),
  results: z.array(z.uuid()).max(30).optional(),
});

/** Saves the caller's own profile. Omitted choices keep their saved value (a new profile shares with the college). */
export function saveSportProfile(scope: Scope, raw: unknown) {
  const input = profileInput.parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account])).rowCount) throw unavailable();
    await client.query(`INSERT INTO sport_player_profile (institution_id,student_id,sport,position,visible,audience,show_position)
      VALUES ($1,$2,$3,$4,$5,coalesce($6,'college'),coalesce($7,true))
      ON CONFLICT(institution_id,student_id) DO UPDATE SET sport=excluded.sport,position=excluded.position,visible=excluded.visible,
        audience=coalesce($6,sport_player_profile.audience),show_position=coalesce($7,sport_player_profile.show_position),updated_at=clock_timestamp()`,
    [scope.institution, scope.account, input.sport, input.position, input.visible, input.audience ?? null, input.showPosition ?? null]);
    if (input.results) {
      const chosen = [...new Set(input.results)];
      const { rows } = await client.query<{ fixture_id: string }>(`SELECT p.fixture_id FROM fixture_participant p
        JOIN sport_fixture f ON (f.institution_id,f.id)=(p.institution_id,p.fixture_id)
        WHERE p.institution_id=$1 AND p.student_id=$2 AND p.fixture_id=ANY($3::uuid[]) AND f.state='completed'`,
      [scope.institution, scope.account, chosen]);
      if (rows.length !== chosen.length) throw new WorkflowError("Only results a match official verified for you can appear on your profile.");
      await client.query("DELETE FROM sport_profile_result WHERE institution_id=$1 AND student_id=$2 AND NOT (fixture_id=ANY($3::uuid[]))",
        [scope.institution, scope.account, chosen]);
      if (chosen.length) await client.query(`INSERT INTO sport_profile_result (institution_id,student_id,fixture_id)
        SELECT $1,$2,unnest($3::uuid[]) ON CONFLICT DO NOTHING`, [scope.institution, scope.account, chosen]);
    }
    await audit(client, scope, scope.institution, !input.visible ? "sport.profile_private"
      : (input.audience ?? "college") === "team" ? "sport.profile_shared_team" : "sport.profile_shared");
  });
}

export type SportProfileResult = { fixture_id: string; label: string; score: string; day: string };
/** audience, show_position and visible are only meaningful on the caller's own row; other rows only hold what was shared. */
export type SportProfile = { student_id: string; name: string; sport: string; position: string | null; visible: boolean;
  audience: "team" | "college" | null; show_position: boolean | null; results: SportProfileResult[] };

/** Profiles the caller may read: their own (as a student), plus shared profiles whose chosen audience includes the caller. */
export async function sportProfiles(scope: Scope): Promise<SportProfile[]> {
  // The team audience is the selected players of any internal team the player is selected for, and that team's coach.
  const teammate = `EXISTS (SELECT 1 FROM team_player pp JOIN sport_team st ON (st.institution_id,st.id)=(pp.institution_id,pp.team_id) AND NOT st.external
      WHERE pp.institution_id=p.institution_id AND pp.student_id=p.student_id AND pp.state='selected'
        AND (st.coach_id=$2 AND $3 IN ('faculty','hod')
          OR ($3='student' AND EXISTS (SELECT 1 FROM team_player vp WHERE (vp.institution_id,vp.team_id)=(pp.institution_id,pp.team_id) AND vp.student_id=$2 AND vp.state='selected'))))`;
  const own = `($3='student' AND p.student_id=$2)`;
  return (await db.query<SportProfile>(`SELECT p.student_id,${studentName("$1", "u.id", "u.name")} AS name,p.sport,
      CASE WHEN ${own} OR p.show_position THEN p.position END AS position,
      ${own} AND p.visible OR NOT ${own} AS visible,
      CASE WHEN ${own} THEN p.audience END AS audience,CASE WHEN ${own} THEN p.show_position END AS show_position,
      coalesce((SELECT json_agg(json_build_object('fixture_id',f.id,'label',h.name||' v '||a.name||' · '||s.name,
          'score',f.home_score||'–'||f.away_score,'day',to_char(lower(f.slot) AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD')) ORDER BY lower(f.slot) DESC)
        FROM sport_profile_result r JOIN fixture_participant fp ON (fp.institution_id,fp.fixture_id,fp.student_id)=(r.institution_id,r.fixture_id,r.student_id)
        JOIN sport_fixture f ON (f.institution_id,f.id)=(r.institution_id,r.fixture_id) AND f.state='completed'
        JOIN sport_tournament s ON (s.institution_id,s.id)=(f.institution_id,f.tournament_id)
        JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id) JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
        WHERE (r.institution_id,r.student_id)=(p.institution_id,p.student_id)),'[]') AS results
    FROM sport_player_profile p JOIN "user" u ON u.id=p.student_id
    WHERE p.institution_id=$1 AND (${own} OR (p.visible AND (p.audience='college' OR ${teammate})))
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p.institution_id AND m.account_id=p.student_id AND m.role='student' AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY name,p.student_id`, [scope.institution, scope.account, scope.role])).rows;
}

/** The caller's verified appearances they may choose to show on their profile. */
export async function verifiedSportResults(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<SportProfileResult>(`SELECT f.id AS fixture_id,h.name||' v '||a.name||' · '||s.name AS label,f.home_score||'–'||f.away_score AS score,
      to_char(lower(f.slot) AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day
    FROM fixture_participant p JOIN sport_fixture f ON (f.institution_id,f.id)=(p.institution_id,p.fixture_id) AND f.state='completed'
    JOIN sport_tournament s ON (s.institution_id,s.id)=(f.institution_id,f.tournament_id)
    JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id) JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
    WHERE p.institution_id=$1 AND p.student_id=$2
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY lower(f.slot) DESC LIMIT 60`, [scope.institution, scope.account])).rows;
}
