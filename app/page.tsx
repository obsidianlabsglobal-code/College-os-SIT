import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { guardianHome } from "../lib/guardian";
import { shellFacts } from "../lib/shell";
import { tours } from "../lib/guide-content";
import { mySuspensions } from "../lib/lifecycle";
import { firstName } from "../lib/first-name";
import { formats, viewerLocale } from "../lib/locale-format";
import { account, expectScope, scope, workspaces } from "../lib/scope";
import { defaultInstitution, myStaffRequests, pendingStaffCount, staffRoleName } from "../lib/staff-join";
import { myJoinRequests, pendingStudentCount } from "../lib/student-admission";
import { Chrome, roleLabels } from "./chrome";
import { FirstSteps } from "./experience/first-steps";
import { InstallBanner } from "./experience/install-banner";
import { Walkthrough } from "./experience/walkthrough";
import { HomeScreen } from "./home/home-screen";
import { TeacherToday } from "./home/teacher-today";
import { homeView } from "../lib/home";
import { Part } from "./part";
import { SemesterNote } from "./semester-note";

// The first page sits beside the layout that holds the "… · College OS" pattern, so it writes its title in full.
export const metadata = { title: { absolute: "Today · College OS" } };

// Today: one calm screen for every role. What to do now, a few lines that need the person. Every other page
// is in the menu and in Ask or search. Charts, reports
// and long lists are on /overview.
export default async function Home({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string; tour?: string; all?: string }> }) {
  const [user, params, jar] = await Promise.all([account(), searchParams, cookies()]);
  const preferred = new URLSearchParams(jar.get("nexus_workspace")?.value);
  const [options] = await Promise.all([workspaces(user.id), expectScope(params.institution ?? preferred.get("institution"), params.role ?? preferred.get("role"))]);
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
  // Everything the screen shows is asked for here, at the same moment, so it reaches the database as one request (lib/read-batch.ts); the frame
  // below asks for its own part of it again and gets the same answer. The day is awaited before anything is sent: when it cannot be read the
  // person gets the error page and its status, never a normal page with a hole in it. The other parts fail one by one.
  const now = new Date(), day = formats(viewerLocale(), here.timezone).weekday(now), facts = shellFacts(current);
  const note = (current.role === "faculty" || current.role === "student") && Part({ name: "home.semester", what: "the dates of your semester", load: () => SemesterNote({ current }) });
  const attendance = current.role === "faculty" && Part({ name: "home.take-attendance", what: "the classes that wait for attendance", load: () => TeacherToday({ current, timezone: here.timezone }) });
  const steps = Part({ name: "home.first-steps", what: "your first steps", load: () => FirstSteps({ current }) });
  const [view, { tour }] = await Promise.all([homeView(current, here.timezone, { unread: facts.then(f => f.unread), alsoTeaches: also, now, all: params.all === "1" }), facts, pendingStudentCount(current).catch(() => 0), pendingStaffCount(current).catch(() => 0)]);
  return <Chrome user={user} current={current}>
    {/* ID-017: the walkthrough opens on first sign-in per role until finished, skipped or turned off; Help can replay it (?tour=1). */}
    {(params.tour === "1" || tour) && <Walkthrough steps={tours[current.role]} institution={current.institution} role={current.role} />}
    <HomeScreen name={firstName(user.name)} date={current.role === "student" ? day : `${day} · ${roleLabels[current.role]}`} view={view}>
      {note}{attendance}{steps}
      <InstallBanner inline />
    </HomeScreen>
  </Chrome>;
}
