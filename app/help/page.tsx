import Link from "next/link";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { account, scope, workspaceQuery, type Role } from "../../lib/scope";
import { help, otherGuides, roleNames } from "../../lib/guide-content";

export const metadata = { title: "Help" };

// ID-017: how to use NEXUS for the viewer's current role, a button to replay the welcome tour, and other roles' guides where they help.
export default async function Help({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const others = otherGuides[current.role];
  const shown: Role = others.includes(params.guide as Role) ? params.guide as Role : current.role;
  const own = shown === current.role;
  return <Chrome user={user} current={current} section="/help">
    <PageHeader title={own ? "Help" : `Help for the ${roleNames[shown].toLowerCase()} role`} parent={{ href: `/?${query}`, label: "Today" }}
      context={own ? "How to do your everyday things here, one step at a time." : `${roleNames[shown]} guide: what this role does in NEXUS, step by step.`} />
    <section className="panel stack" aria-labelledby="tour-title">
      <h2 id="tour-title">Welcome tour</h2>
      <p>A short tour of your Today page, one part at a time.</p>
      <div className="row">
        <Link className="button" href={`/?${query}&tour=1`}>Show the welcome tour again</Link>
        {own && current.role === "driver" && <Link className="button secondary" href="/driver">Open NEXUS Driver</Link>}
        {!own && <Link className="button secondary" href={`/help?${query}`}>Back to my guide</Link>}
      </div>
    </section>
    <div className="help-guide stack">
      {help[shown].map((section, n) => <section key={section.title} className="panel stack" aria-labelledby={`help-${n}`}>
        <h2 id={`help-${n}`}>{section.title}</h2>
        <ol>{section.steps.map(step => <li key={step}>{step}</li>)}</ol>
      </section>)}
    </div>
    <p><Link href="/help/accessibility">Accessibility: what works for everyone, and what does not yet</Link></p>
    {current.role === "admin" && <p><Link href="/help/software">College OS and other software: how a website reads the timetable and notices</Link></p>}
    {others.length > 0 && <nav className="panel stack" aria-labelledby="other-guides">
      <h2 id="other-guides">Guides for other roles</h2>
      <ul className="items">{others.filter(role => role !== shown).map(role =>
        <li key={role}><Link href={`/help?${query}&guide=${role}`}>{roleNames[role]} guide</Link></li>)}</ul>
    </nav>}
  </Chrome>;
}
