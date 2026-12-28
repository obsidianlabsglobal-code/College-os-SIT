import { notFound } from "next/navigation";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { AttendanceCharts } from "../attendance/attendance-charts";
import { HodAttendance } from "../attendance/hod-attendance";
import { AttendanceMinimumForm } from "../attendance/minimum-form";
import { PrincipalAttendance } from "../attendance/principal-attendance";
import { Chrome } from "../chrome";
import { MissionControl } from "../faculty/mission-control";
import { AdminBoard, HodBoard, PrincipalBoard } from "../leadership/boards";
import { OpenAtHash } from "../experience/open-at-hash";
import styles from "./fold.module.css";
import Link from "next/link";
import { Framed } from "../skeleton";
import { PageHeader } from "../page-header";
import { StudentHome, StudentHomeLoading } from "../student/home";

export const metadata = { title: "Full overview" };

// Everything the homes used to hold on one page: charts, reports, lists and settings for the person's role. The home links here as "Full
// overview"; the home itself keeps only what needs them now (app/page.tsx). Its parts are closed until
// one is opened; ?all=1 opens every part, and a link with #… opens the part it points into.
export default async function Overview({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string; all?: string }> }) {
  const [user, params] = await Promise.all([account(), searchParams]);
  const current = await scope(params.institution, params.role);
  if (current.role === "transport" || current.role === "driver") notFound();
  const timezone = (await workspaces(user.id)).find(o => o.id === current.institution && o.role === current.role)?.timezone ?? "Asia/Kolkata";
  const query = workspaceQuery(current), all = params.all === "1", charts = (heading: string) => <AttendanceCharts current={current} timezone={timezone} heading={heading} />;
  return <Chrome user={user} current={current} section="/overview">
    <PageHeader title="Full overview" parent={{ href: `/?${query}`, label: "Today" }} context="Charts, lists and reports for your role. Open the part you want." />
    <p><Link className={styles.all} href={`/overview?${query}${all ? "" : "&all=1"}`}>{all ? "Close all parts" : "Open all parts"}</Link></p>
    {current.role !== "student" && <OpenAtHash />}
    {current.role === "student" && <Framed fallback={<StudentHomeLoading />}><StudentHome key={String(all)} current={current} timezone={timezone} all={all} /></Framed>}
    {current.role === "faculty" && <MissionControl key={String(all)} current={current} timezone={timezone} all={all} />}
    {/* Leaders: the day's decisions first, attendance right under the focus slab, settings last. */}
    {current.role === "principal" && <PrincipalBoard key={String(all)} all={all} current={current} timezone={timezone} attendance={<>{charts("College attendance at a glance")}<PrincipalAttendance current={current} /></>} />}
    {current.role === "admin" && <AdminBoard key={String(all)} all={all} current={current} timezone={timezone} attendance={charts("College attendance at a glance")} settings={<AttendanceMinimumForm current={current} />} />}
    {current.role === "hod" && <HodBoard key={String(all)} all={all} current={current} attendance={<>{charts("Department attendance at a glance")}<HodAttendance current={current} timezone={timezone} /><AttendanceMinimumForm current={current} /></>} />}
  </Chrome>;
}
