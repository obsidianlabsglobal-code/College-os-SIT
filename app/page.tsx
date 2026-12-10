import { defaultInstitution, myStaffRequests, staffRoleName } from "../lib/staff-join";
import { MissionControl } from "./faculty/mission-control";
import { account, scope, workspaceQuery, workspaces } from "../lib/scope";
import { AdminBoard, HodBoard, PrincipalBoard } from "./leadership/boards";
import { HodAttendance } from "./attendance/hod-attendance";
import { PrincipalAttendance } from "./attendance/principal-attendance";
import { AttendanceMinimumForm } from "./attendance/minimum-form";
import { AttendanceCharts } from "./attendance/attendance-charts";
import { Suspense } from "react";
import { ExperienceHeading } from "./experience/heading";
import { StudentHome, StudentHomeLoading } from "./student/home";
import { cookies } from "next/headers";
import { Chrome, roleLabels } from "./chrome";
import { transportRoutesPublished } from "../lib/transport/catalog";
import { FirstSteps } from "./experience/first-steps";
import Link from "next/link";
import { myJoinRequests, recentlyApproved } from "../lib/student-admission";
import { mySuspensions } from "../lib/lifecycle";
import { viewerLocale } from "../lib/locale-format";
import { walkthroughDue } from "../lib/guide";
import { guardianHome } from "../lib/guardian";
import { redirect } from "next/navigation";
import { tours } from "../lib/guide-content";
import { Walkthrough } from "./experience/walkthrough";

export default async function Home({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string; tour?: string }> }) {
  const user = await account();
  const options = await workspaces(user.id);
  const params = await searchParams;
  const preferred = new URLSearchParams((await cookies()).get("nexus_workspace")?.value);
  const first = options.find(option => option.id === preferred.get("institution") && option.role === preferred.get("role")) ?? options[0];
  const current = first ? await scope(params.institution ?? first.id, params.role ?? first.role) : null;
  const workspace = options.find(option => option.id === current?.institution && option.role === current?.role);
  // ID-017: the walkthrough opens on first sign-in per role until finished, skipped or turned off; Help can replay it (?tour=1).
  const tourDue = current && params.tour !== "1" ? walkthroughDue(current) : Promise.resolve(Boolean(current));
  const tourFor = (due: boolean) => current && due
    ? <Walkthrough steps={tours[current.role]} institution={current.institution} role={current.role} /> : null;
  if (current?.role === "student") {
    // The bus stop prompt only makes sense once the college has published a real route (the bus pilot is not live yet).
    const [newlyJoined, routes, due] = await Promise.all([recentlyApproved(current), transportRoutesPublished(current.institution), tourDue]);
    const tour = tourFor(due);
    return <Chrome user={user} current={current}>
      {tour}
      {newlyJoined && routes && <section className="panel stack" aria-labelledby="next-step">
        <h2 id="next-step">Next: pick your bus stop</h2>
        <p className="meta">Choose the route and stop you use, so you see your bus and get its 5-minute alert.</p>
        <div><Link className="button" href={`/transport?institution=${current.institution}&role=student`}>Pick my route and stop</Link></div>
      </section>}
      <Suspense fallback={<StudentHomeLoading />}>
        <StudentHome current={current} name={user.name} timezone={workspace?.timezone ?? "UTC"} />
      </Suspense>
    </Chrome>;
  }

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
  const tour = tourFor(await tourDue);
  const leader = current?.role === "hod" || current?.role === "admin" || current?.role === "principal";
  const zone = workspace?.timezone ?? "Asia/Kolkata";
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: zone }).format(new Date()));
  const firstName = user.name.trim().split(/\s+/)[0];
  const partOfDay = `Good ${hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}`;
  // Teachers get the same warm heading as students; the other roles keep their role as the title.
  const teacher = current?.role === "faculty" && firstName;
  const greeting = teacher ? partOfDay : `${partOfDay}${firstName ? `, ${firstName}` : ""}`;
  return <Chrome user={user} current={current}>
    {tour}
    <ExperienceHeading greeting={greeting} title={teacher ? <><span className="nx-serif">Good to see you,</span> {firstName}.</> : current ? roleLabels[current.role] : "Your workspace"}
      context={current?.role === "faculty" ? "Take attendance, enter marks and post notices for the subjects you teach." :
        current?.role === "hod" ? "Approve people joining, check attendance and post notices for your department." :
        current?.role === "principal" ? "See how the college is doing, decide what is waiting for you and post notices." :
        current?.role === "admin" ? "Approve people joining, set up classes and subjects, and post notices." :
        current?.role === "transport" ? "Run routes, buses and transport reports for the departments that are switched on." :
        current?.role === "driver" ? "Your trips and transport reports." : undefined} />
    {!current && <p className="panel">Your account has no active institutional workspace.</p>}
    {current && !leader && current.role !== "faculty" && <FirstSteps current={current} college={workspace?.name ?? ""} />}
    {/* Office, HOD and principal accounts that also teach here land on their leader home (it sorts first), which has no roll
        sheet: point them straight to their teacher workspace's attendance. */}
    {current && leader && options.some(o => o.id === current.institution && o.role === "faculty") &&
      <section className="panel row" aria-label="You also teach here">
        <p><strong>You also teach here.</strong> Attendance for your classes is in your teacher workspace.</p>
        <Link className="button" href={`/?institution=${current.institution}&role=faculty#attendance-workbench`}>Take attendance</Link>
      </section>}
    {/* Leaders: the day's decisions first, attendance right under the focus slab, settings last. */}
    {current?.role === "principal" && <PrincipalBoard current={current} timezone={workspace?.timezone ?? "Asia/Kolkata"}
      attendance={<><AttendanceCharts current={current} timezone={workspace?.timezone ?? "Asia/Kolkata"} heading="College attendance at a glance" /><PrincipalAttendance current={current} /></>} />}
    {current?.role === "admin" && <AdminBoard current={current} timezone={workspace?.timezone ?? "Asia/Kolkata"}
      attendance={<AttendanceCharts current={current} timezone={workspace?.timezone ?? "Asia/Kolkata"} heading="College attendance at a glance" />}
      settings={<AttendanceMinimumForm current={current} />} />}
    {current?.role === "hod" && <HodBoard current={current}
      attendance={<><AttendanceCharts current={current} timezone={workspace?.timezone ?? "Asia/Kolkata"} heading="Department attendance at a glance" /><HodAttendance current={current} timezone={workspace?.timezone ?? "Asia/Kolkata"} /><AttendanceMinimumForm current={current} /></>} />}
    {current?.role === "hod" && <nav className="panel row" aria-label="Student care">
      <Link className="button secondary" href={`/mentoring/diary?${workspaceQuery(current)}`}>Proctor records</Link>
      <Link className="button secondary" href={`/mentoring/ptm?${workspaceQuery(current)}`}>Parent–teacher meetings</Link>
      <Link className="button secondary" href={`/cases/anti-ragging?${workspaceQuery(current)}`}>Anti-ragging</Link>
    </nav>}
    {current?.role === "faculty" && <MissionControl current={current} timezone={workspace?.timezone ?? "Asia/Kolkata"} />}
    {/* A teacher's and a leader's daily work comes first; the welcome steps follow below it. */}
    {current && (leader || current.role === "faculty") && <FirstSteps current={current} college={workspace?.name ?? ""} />}
  </Chrome>;
}
