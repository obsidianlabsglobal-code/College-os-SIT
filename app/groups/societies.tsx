import Link from "next/link";
import { academicSocieties } from "../../lib/academic-societies";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { studentLifeAction } from "../actions/student-life";
import { ActionForm } from "../forms";

const membershipText: Record<string, string> = { active: "You are a member", requested: "Membership requested", invited: "You are invited" };

// SL-004: discover academic societies and join, through CLUBVERSE.
export async function AcademicSocieties({ current, search }: { current: Scope; search: string }) {
  const societies = await academicSocieties(current, search);
  const query = workspaceQuery(current);
  return <section className="panel stack" aria-labelledby="societies-title">
    <h2 id="societies-title">Academic societies</h2>
    <p className="meta">Recognized subject communities and department associations. Open societies take you in at once; others ask the society to approve.</p>
    <form className="form" action="/groups">
      <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
      <label>Search societies<input name="society" type="search" defaultValue={search} maxLength={120} /></label>
      <div><button className="button secondary">Search</button></div>
    </form>
    {societies.length ? <ul className="items">{societies.map(s => {
      const state = s.membership && membershipText[s.membership];
      const canJoin = !["active", "requested"].includes(s.membership ?? "") && (s.joining !== "invitation" || s.membership === "invited");
      return <li key={s.id}><article aria-label={s.name} className="stack">
        <div className="row spread"><Link href={`/clubverse/${s.id}?${query}`}>{s.name}</Link>{state && <span className="tag">{state}</span>}</div>
        {s.kind && <p className="meta">{s.kind}</p>}
        <p className="prose-text">{s.purpose}</p>
        {canJoin && <ActionForm action={studentLifeAction} context={current} operation="society-join"
          label={s.membership === "invited" ? "Accept invitation" : s.joining === "open" ? `Join ${s.name}` : `Request to join ${s.name}`}>
          <input type="hidden" name="club" value={s.id} /></ActionForm>}
      </article></li>;
    })}</ul> : <p className="empty-state">No academic societies {search ? "match this search" : "are recognized yet"}.</p>}
  </section>;
}
