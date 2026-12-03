import type { Scope } from "../../lib/scope";
import { eligibilityReason } from "../../lib/sports";
import type { Specialization, SpecializationTeam } from "../../lib/sport-specialization";

// SL-002: the student's own sports specialization with the matching teams. Cards on phones, a table on laptops.
function status(t: SpecializationTeam) {
  if (t.my_state === "selected") return "Selected for the squad";
  if (t.my_state === "requested") return "Trial requested";
  if (t.my_state === "declined") return `Not selected${t.my_reason ? ` · ${t.my_reason}` : ""}`;
  if (!t.trials_open) return "Trials closed";
  return t.eligible ? "Trials open · you can request one below" : `Trials open · ${eligibilityReason(t.department, t.needs_enrolment)}`;
}

export function SportSpecialization({ current, specialization, audience = null }: { current: Scope; specialization: Specialization; audience?: "team" | "college" | null }) {
  const { profile, teams } = specialization;
  const query = new URLSearchParams({ institution: current.institution, role: current.role });
  return <section className="panel stack" aria-labelledby="specialization-title">
    <h2 id="specialization-title">My sports specialization</h2>
    {!profile ? <p>You have not added your sport yet. Add your sport and position under Sporting profiles below to see the teams that match it.</p> : <>
      <p><strong>{profile.sport}</strong> · {profile.position} · <span className="tag">{!profile.visible ? "Private to me" : audience === "team" ? "Shared with my team-mates and coach" : "Shared within my college"}</span></p>
      {teams.length ? <>
        <ul className="items only-phone">{teams.map(t => <li key={t.id} className="stack">
          <h3>{t.name}</h3>
          <p className="meta">{t.department ?? "Open to all departments"} · Coach: {t.coach ?? "not assigned"}</p>
          <p>{status(t)}</p>
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Teams for my sport">
          <thead><tr><th scope="col">Team</th><th scope="col">Department</th><th scope="col">Coach</th><th scope="col">Where I stand</th></tr></thead>
          <tbody>{teams.map(t => <tr key={t.id}><th scope="row">{t.name}</th><td>{t.department ?? "Open to all departments"}</td>
            <td>{t.coach ?? "Not assigned"}</td><td>{status(t)}</td></tr>)}</tbody>
        </table></div>
        <p><a className="button secondary" href={`/sports?${query}&sport=${encodeURIComponent(teams[0].sport)}#teams-title`}>Show only {teams[0].sport} teams</a></p>
      </> : <p className="empty-state">No college team plays {profile.sport} yet.</p>}
    </>}
  </section>;
}
