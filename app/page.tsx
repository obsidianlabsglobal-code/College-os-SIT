import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { feesPreviewAvailable } from "../lib/fees-preview";
import { guardianHome } from "../lib/guardian";
import { shellFacts } from "../lib/shell";
import { tours } from "../lib/guide-content";
import { mySuspensions } from "../lib/lifecycle";
import { formats, viewerLocale } from "../lib/locale-format";
import { account, scope, workspaceQuery, workspaces, type Scope } from "../lib/scope";
import { defaultInstitution, myStaffRequests, staffRoleName } from "../lib/staff-join";
import { myJoinRequests } from "../lib/student-admission";
import { workspaceMenu } from "../lib/workspace-menu";
import { Chrome, roleLabels } from "./chrome";
import { FirstSteps } from "./experience/first-steps";
import { Walkthrough } from "./experience/walkthrough";
import { HomeLoading, HomeScreen } from "./home/home-screen";
import { TeacherToday } from "./home/teacher-today";
import { homeView } from "../lib/home";
import { SemesterNote } from "./semester-note";

// The first page sits beside the layout that holds the "… · College OS" pattern, so it writes its title in full.
export const metadata = { title: { absolute: "Today · College OS" } };

// Today: one calm screen for every role. What to do now, at most five lines that need the person, then the menu's groups. Charts, reports
// and long lists are on /overview.
export default async function Home({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string; tour?: string }> }) {
  const user = await account();
  const options = await workspaces(user.id);
  const params = await searchParams;
  const preferred = new URLSearchParams((await cookies()).get("nexus_workspace")?.value);
  const first = options.find(option => option.id === preferred.get("institution") && option.role === preferred.get("role")) ?? options[0];
  const current = first ? await scope(params.institution ?? first.id, params.role ?? first.role) : null;
  if (!current) {
    const college = await defaultInstitution();
    const [requests, held, guardian, staffAsks] = await Promise.all([myJoinRequests(user), mySuspensions(user.id), guardianHome({ id: user.id, email: user.email }),
      college ? myStaffRequests(user, college) : Promise.resolve([])]);
    // GU-001: a guardian account has no workspace; its own page lists invitations and students who share with it.
    if (guardian.invitations.length || guardian.links.length) redirect("/guardian");
    const day = (iso: string) => new Intl.DateTimeFormat(viewerLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
    return <Chrome user={user} current={null}>
      <section className="panel stack" aria-labelledby="no-workspace">
        <h1 id="no-workspace">Not joined yet</h1>
        {held.map(h => <p key={h.institution}>Your access to {h.institution} is suspended{h.until ? ` until ${day(h.until)}` : ""}. Ask the college office if you think this is a mistake.</p>)}
        {requests.length ? <ul className="items">{requests.map(r => <li key={r.id}>{r.institution} · {r.section} · {r.state === "pending" ? "Waiting for your teacher's approval" : r.state === "approved" ? "Approved" : `Not approved: ${r.reason}`}</li>)}</ul>
          : !staffAsks.length && <p>Your account has not joined a college yet. Open the join link for your role.</p>}
        {staffAsks.length > 0 && <ul className="items">{staffAsks.map(r => <li key={r.id}>{staffRoleName[r.role]} · {r.state === "pending" ? "Waiting for the college office to approve" : r.state === "approved" ? "Approved" : `Not approved: ${r.reason}`}</li>)}</ul>}
        {!requests.length && !staffAsks.length && <p className="row"><Link className="button" href="/join/student">Student</Link>
          <Link className="button secondary" href="/join/faculty">Faculty</Link><Link className="button secondary" href="/join/hod">HOD</Link>
          <Link className="button secondary" href="/join/principal">Principal</Link><Link className="button secondary" href="/join/admin">Administration</Link></p>}
      </section>
    </Chrome>;
  }
  const here = options.find(option => option.id === current.institution && option.role === current.role)!;
  const also = options.some(o => o.id === current.institution && o.role === "faculty") && ["hod", "admin", "principal"].includes(current.role);
  return <Chrome user={user} current={current}>
    {/* ID-017: the walkthrough opens on first sign-in per role until finished, skipped or turned off; Help can replay it (?tour=1). */}
    {(params.tour === "1" || (await shellFacts(current)).tour) && <Walkthrough steps={tours[current.role]} institution={current.institution} role={current.role} />}
    <Suspense fallback={<HomeLoading />}><Today user={user} current={current} college={here.name} timezone={here.timezone} alsoTeaches={also} /></Suspense>
  </Chrome>;
}

type TodayProps = { user: { id: string; name: string; email: string }; current: Scope; college: string; timezone: string; alsoTeaches: boolean };
/** The role's own day, streamed behind "Loading your day" so the page frame shows at once. */
async function Today({ user, current, college, timezone, alsoTeaches }: TodayProps) {
  const now = new Date(), query = workspaceQuery(current), day = formats(viewerLocale(), timezone).weekday(now);
  const view = await homeView(current, timezone, { unread: (await shellFacts(current)).unread, alsoTeaches, now });
  return <HomeScreen role={current.role} query={query} name={user.name.trim().split(/\s+/)[0]} date={current.role === "student" ? day : `${day} · ${roleLabels[current.role]}`} view={view}
    groups={workspaceMenu(current.role, query, { fees: feesPreviewAvailable(current, user) }).groups}>
    {(current.role === "faculty" || current.role === "student") && <SemesterNote current={current} />}
    {current.role === "faculty" && <TeacherToday current={current} timezone={timezone} />}
    <FirstSteps current={current} college={college} />
  </HomeScreen>;
}
