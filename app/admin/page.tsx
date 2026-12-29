import Link from "next/link";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { pendingStaffCount } from "../../lib/staff-join";
import { pendingStudentCount } from "../../lib/student-admission";
import { Chrome } from "../chrome";
import { Icon, type IconName } from "../experience/workspace-icon";
import { PageHeader } from "../page-header";
import type { Hue } from "../../lib/areas";
import styles from "../home/home.module.css";
import { AccessView, ClassesView, CollegeView, JoiningView, PeopleView, SubjectsView } from "./views";

// The index of College setup: six places, each a small view of its own. `holds` lists the ids of the sections inside, so an old link such as
// /admin#admin-rosters scrolls to the right line here (a browser never sends the part after # to the server).
type View = "people" | "classes" | "subjects" | "joining" | "access" | "college";
const views: Record<View, { title: string; hint: string; icon: IconName; hue: Hue | "steel"; holds: string[] }> = {
  people: { title: "People and roles", hint: "Give or end a role, find a person, lend an office duty", icon: "people", hue: "cyan", holds: ["admin-access", "delegation-title", "permission-matrix-title"] },
  classes: { title: "Classes", hint: "See who is in a class, add a person or take one out", icon: "grad", hue: "sky", holds: ["admin-rosters"] },
  subjects: { title: "Subjects and terms", hint: "Departments, subjects, sections and terms, and their names", icon: "book", hue: "lavender", holds: ["admin-catalog", "admin-structure", "rename-title", "retire-title"] },
  joining: { title: "Joining the college", hint: "Join codes, new staff and students, departments switched on, privacy notice", icon: "usercheck", hue: "mint", holds: ["pilot-onboarding", "join-codes", "pilot-departments", "privacy-notice", "student-admission"] },
  access: { title: "Pause or end access", hint: "For someone who is away, leaving on a date, or has left", icon: "shield", hue: "gold", holds: ["suspension-title", "schedule-end-title", "offboard-title"] },
  college: { title: "College details", hint: "Name, logo, date format, campuses and the college calendar", icon: "building", hue: "steel", holds: ["college-title", "calendar-title"] },
};
type Search = { institution?: string; role?: string; view?: string; done?: string; roster?: string; people?: string; q?: string };
// Addresses from before the views existed still open the right one.
const viewOf = ({ view, done, roster, people }: Search): View | null => view && Object.hasOwn(views, view) ? view as View
  : done === "suspended" || done === "reinstated" ? "access" : roster ? "classes" : people ? "people" : null;

export async function generateMetadata({ searchParams }: { searchParams: Promise<Search> }) {
  const view = viewOf(await searchParams);
  return { title: view ? `${views[view].title}, College setup` : "College setup" };
}

export default async function Admin({ searchParams }: { searchParams: Promise<Search> }) {
  const [selection, user] = await Promise.all([searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  if (current.role !== "admin") notFound();
  const query = workspaceQuery(current), view = viewOf(selection), q = selection.q?.trim().slice(0, 120) || undefined;
  if (view) return <Chrome user={user} current={current} section="/admin">
    <PageHeader title={views[view].title} parent={{ href: `/admin?${query}`, label: "College setup" }} context={views[view].hint + "."} />
    {view === "people" && <PeopleView current={current} q={q} everyone={selection.people === "students"} />}
    {view === "classes" && <ClassesView current={current} roster={selection.roster} q={q} />}
    {view === "subjects" && <SubjectsView current={current} />}
    {view === "joining" && <JoiningView current={current} />}
    {view === "access" && <AccessView current={current} done={selection.done} />}
    {view === "college" && <CollegeView current={current} />}
  </Chrome>;
  const [students, staff] = await Promise.all([pendingStudentCount(current), pendingStaffCount(current)]);
  const waiting = [[students, "student", "/approvals/students"], [staff, "staff member", "/approvals/staff"]] as const;
  const also = [["/subjects", "Class subjects", "Which subjects a class has, and who teaches them"], ["/admin/semester", "Next semester", "Move a class to its next semester"],
    ["/admin/roster-import", "Import teachers and students", "From the college’s own sheet"], ["/admin/students", "Student records", "Names, USNs and classes"],
    ["/admin/pilot-health", "Setup progress", "What is done and what is left"], ["/admin/channels", "Phone, email and text alerts", "Which alerts can go out"],
    ["/admin/privacy", "Privacy and staff sign-in", "Who to ask about data, and which staff use a second step"],
    ["/admin/software", "Keys for other software", "Let the college website show the timetable and notices"]] as const;
  return <Chrome user={user} current={current} section="/admin">
    <PageHeader title="College setup" parent={{ href: `/?${query}`, label: "Today" }} context="Choose what you want to change." />
    <div className={styles.home}>
      {waiting.some(([n]) => n > 0) && <p className="row">{waiting.filter(([n]) => n > 0).map(([n, word, path]) =>
        <Link key={path} className="button" href={`${path}?${query}`}>{n} {word}{n === 1 ? "" : "s"} waiting to join</Link>)}</p>}
      <ul className={styles.list} aria-label="Parts of College setup">{(Object.entries(views) as [View, (typeof views)[View]][]).map(([key, v]) => <li key={key} className={styles.place}>
        {v.holds.map(id => <span key={id} id={id} className={styles.old} />)}
        <Link href={`/admin?${query}&view=${key}`}>
          <span className={styles.mark} data-hue={v.hue}><Icon name={v.icon} size={18} /></span>
          <span className={styles.text}><strong>{v.title}</strong><span className={styles.why}>{v.hint}</span></span>
          <Icon name="chevron" size={18} />
        </Link></li>)}</ul>
      <section className={styles.rest} aria-labelledby="setup-also">
        <h2 id="setup-also">Also for setup</h2>
        <ul className={styles.list}>{also.map(([path, title, hint]) => <li key={path}><Link href={`${path}?${query}`}>
          <span className={styles.text} style={{ gridColumn: "1 / 3" }}><strong>{title}</strong><span className={styles.why}>{hint}</span></span><Icon name="chevron" size={18} /></Link></li>)}</ul>
      </section>
    </div>
  </Chrome>;
}
