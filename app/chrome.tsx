import { cookies } from "next/headers";
import { Brand } from "./experience/brand";
import { ThemePicker } from "./experience/theme";
import { InstallApp } from "./experience/app-shell";
import { GlobalSearch } from "./experience/global-search";
import { PhoneMoreSlot } from "./experience/phone-more-slot";
import { InstallBanner } from "./experience/install-banner";
import { themePreference } from "./experience/theme-preference";
import type { Icon } from "./experience/workspace-icon";
import type { ComponentProps } from "react";
import Link from "next/link";
import type { ReactNode } from "react";
import { signOut } from "./actions/session";
import { WorkspaceNavigation } from "./workspace-navigation";
import { chooseWorkspace } from "./actions/workspace";
import { workspaces, workspaceQuery, type Scope } from "../lib/scope";
import { feesPreviewAvailable } from "../lib/fees-preview";
import { preferences } from "../lib/preferences";
import { collegeBranding } from "../lib/institution-profile";
import { consentNeeded } from "../lib/consent";
import { redirect } from "next/navigation";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const roleLabels = {
  student: "Student",
  faculty: "Faculty",
  hod: "Department head",
  admin: "Institution admin",
  principal: "Principal",
  transport: "Transport office",
  driver: "Driver",
} satisfies Record<Scope["role"], string>;

type Destination = "/guardians" | "/aura/agents" | "/learning" | "/search" | "/approvals/students" | "/transport" | "/outcomes" | "/facilities" | "/careers" | "/sports" | "/settings" | "/support" | "/meetings" | "/decisions" | "/certificates" | "/groups" | "/profile" | "/work" | "/growth" | "/policies" | "/questions" | "/exams" | "/improvement" | "/accreditation" | "/partnerships" | "/cases" | "/mentoring" | "/calendar" | "/catalog" | "/history" | "/audit" | "/automation" | "/fees" | "/letters" | "/opportunities" | "/" | "/grading" | "/notices" | "/requests" | "/admin" | "/clubverse" | "/aura" | "/timetable" | "/scholarships" | "/procurement" | "/finance" | "/indicators" | "/sustainability" | "/budgets" | "/volunteering" | "/help";
const labels: Record<Destination, string> = {
  "/guardians": "Guardian access",
  "/fees": "Fees & dues", "/finance": "Finance",
  "/opportunities": "Opportunities",
  "/": "Today",
  "/timetable": "Timetable",
  "/letters": "Letter drafts",
  "/grading": "Evaluation queue",
  "/notices": "Notices",
  "/clubverse": "CLUBVERSE",
  "/aura": "AURA",
  "/aura/agents": "AURA agents",
  "/requests": "Service requests",
  "/automation": "Automation",
  "/audit": "Audit log",
  "/history": "Assessment history",
  "/calendar": "Calendar",
  "/mentoring": "Mentoring",
  "/cases": "Cases",
  "/exams": "Examinations",
  "/policies": "Policies",
  "/growth": "Development and research",
  "/work": "My work",
  "/certificates": "Certificates",
  "/meetings": "Meetings",
  "/settings": "Settings",
  "/sports": "Sports",
  "/careers": "Careers",
  "/facilities": "Rooms, labs and library",
  "/outcomes": "Outcomes",
  "/transport": "Transport",
  "/approvals/students": "Student approvals",
  "/search": "Search",
  "/learning": "My learning",
  "/support": "Support services",
  "/decisions": "Decision simulation",
  "/indicators": "Cohort indicators",
  "/sustainability": "Resource use",
  "/groups": "Study groups",
  "/profile": "My profile",
  "/questions": "Question bank",
  "/improvement": "Improvement actions",
  "/accreditation": "Accreditation evidence",
  "/partnerships": "Industry partnerships",
  "/catalog": "Course catalog",
  "/admin": "Academic setup and roles",
  "/scholarships": "Scholarships",
  "/procurement": "Purchase requests",
  "/budgets": "Budgets and spending",
  "/volunteering": "Volunteering",
  "/help": "Help",
};

const icons: Record<Destination, ComponentProps<typeof Icon>["name"]> = {
  "/guardians": "people",
  "/fees": "service", "/finance": "service",
  "/opportunities": "service",
  "/": "home", "/timetable": "calendar", "/grading": "check", "/notices": "notice", "/clubverse": "people",
  "/aura": "spark", "/aura/agents": "spark", "/automation": "spark", "/audit": "book", "/history": "check", "/calendar": "calendar", "/mentoring": "people", "/cases": "service", "/exams": "calendar", "/policies": "book", "/growth": "spark", "/work": "check", "/certificates": "book", "/meetings": "people", "/settings": "check", "/sports": "people", "/careers": "service", "/facilities": "book", "/outcomes": "check", "/transport": "calendar", "/approvals/students": "check", "/search": "book", "/learning": "spark", "/support": "service", "/decisions": "spark", "/groups": "people", "/profile": "people", "/questions": "book", "/improvement": "check", "/accreditation": "check", "/partnerships": "service", "/catalog": "book", "/requests": "service", "/admin": "book", "/letters": "notice", "/scholarships": "service", "/procurement": "service", "/indicators": "check", "/sustainability": "book", "/budgets": "book", "/volunteering": "people", "/help": "book",
};

// The transport module (codex/transport) owns app/transport; show its link once that page exists, so no build links to a 404.
export const transportBuilt = existsSync(join(process.cwd(), "app", "transport", "page.tsx"));
const dock: Destination[] = ["/", "/timetable", "/aura", "/clubverse", "/notices", "/requests", "/opportunities"];

export async function Chrome({ user, current, section = "/", children, skipConsent = false }: {
  user: { id: string; name: string; email?: string };
  current: Scope | null;
  section?: Destination;
  children: ReactNode;
  skipConsent?: boolean;
}) {
  // A college that requires the privacy notice shows it before any workspace page.
  if (current && !skipConsent && await consentNeeded(current)) redirect(`/consent?${workspaceQuery(current)}`);
  const [options, cookieJar, chosen, branding] = await Promise.all([workspaces(user.id), cookies(), current ? preferences(current) : null, current ? collegeBranding(current) : null]);
  const selected = options.find(option => option.id === current?.institution && option.role === current.role);
  const query = current ? workspaceQuery(current) : "";
  const home = query ? `/?${query}` : "/";
  const destinations: Destination[] = current?.role === "faculty" ? ["/", "/grading", "/notices"] : ["/", "/notices"];
  if (current && ["student", "faculty", "admin", "hod"].includes(current.role)) destinations.splice(1, 0, "/timetable");
  if (current && ["student", "faculty", "admin"].includes(current.role)) destinations.push("/clubverse");
  if (current?.role === "student" || current?.role === "admin") destinations.push("/requests");
  if (current?.role === "student" || current?.role === "admin") destinations.push("/opportunities");
  if (current?.role === "admin") destinations.push("/admin");
  if (current?.role === "admin" || current?.role === "principal") destinations.push("/automation");
  if (current?.role === "admin") destinations.push("/audit");
  if (current?.role === "student") destinations.push("/history", "/learning");
  if (current?.role === "student" || current?.role === "faculty") destinations.push("/calendar");
  if (current) destinations.push("/catalog");
  if (current && ["student", "faculty", "admin"].includes(current.role)) destinations.push("/mentoring");
  // GU-001 to GU-011: the office's switch and checks, a student's guardian links and grants, a teacher's guardian messages.
  if (current && ["student", "faculty", "hod", "admin"].includes(current.role)) destinations.push("/guardians");
  if (current) destinations.push("/cases", "/exams");
  if (current && current.role !== "student") destinations.push("/improvement");
  if (current && ["hod", "admin", "principal"].includes(current.role)) destinations.push("/accreditation");
  if (current && current.role !== "student") destinations.push("/partnerships");
  if (current?.role === "faculty") destinations.push("/questions", "/approvals/students");
  if (current && ["faculty", "hod", "principal", "admin"].includes(current.role)) destinations.push("/growth");
  if (current) destinations.push("/policies");
  if (current?.role === "student" || current?.role === "faculty") destinations.push("/aura");
  if (current && ["student", "faculty", "admin", "principal"].includes(current.role)) destinations.push("/aura/agents");
  // Design Bible student dock: Today, Timetable (learn), AURA, Campus first; the rest sit under More.
  const rank = (d: Destination) => dock.includes(d) ? dock.indexOf(d) : dock.length;  // unlisted pages follow, in insertion order
  if (current?.role === "student") destinations.sort((a, b) => rank(a) - rank(b));

  if (current && current.role !== "student") destinations.splice(1, 0, "/work");
  if (current?.role === "student") destinations.push("/groups", "/profile");
  if (current && current.role !== "student") destinations.push("/meetings");
  if (current?.role === "principal") destinations.push("/decisions");
  if (current?.role === "admin" || current?.role === "principal") destinations.push("/indicators", "/sustainability");
  if (current?.role === "student" || current?.role === "admin") destinations.push("/certificates");
  if (current && feesPreviewAvailable(current,user)) destinations.push("/fees");
  if (current && ["student", "admin", "principal"].includes(current.role)) destinations.push("/finance");
  if (current && ["student", "admin", "principal"].includes(current.role)) destinations.push("/scholarships");
  if (current && ["faculty", "hod", "admin", "principal"].includes(current.role)) destinations.push("/procurement");
  if (current && ["hod", "admin", "principal"].includes(current.role)) destinations.push("/budgets");

  if (current && current.role !== "principal") destinations.push("/sports");
  if (current && ["student", "faculty", "admin"].includes(current.role)) destinations.push("/volunteering");
  if (current && ["student", "admin", "principal"].includes(current.role)) destinations.push("/careers");
  if (current && current.role !== "principal") destinations.push("/facilities");
  if (current) destinations.push("/outcomes");
  if (current) destinations.push("/search", "/letters", "/support", "/settings");
  // Students get Transport in the dock (second); staff find it under More so it doesn't displace their dock items.
  if (current?.role === "student" && transportBuilt) destinations.splice(1, 0, "/transport");
  else if (current && transportBuilt) destinations.push("/transport");
  // Transport office and drivers see only what their work needs.
  if (current?.role === "transport" || current?.role === "driver") destinations.splice(0, destinations.length,
    ...(["/", ...(transportBuilt ? ["/transport" as const] : []), "/cases", "/notices", ...(current.role === "transport" ? ["/aura/agents" as const] : []), "/support", "/settings"] as Destination[]));
  if (current) destinations.push("/help");  // ID-017: every role's own guide, last in the menu

  return <div className={current ? "app-shell" : "app-shell app-shell-single"} data-text={chosen?.large_text ? "large" : undefined} data-motion={chosen?.reduced_motion ? "reduce" : undefined}>
    <header className="app-top">
      <Link href={home} className="brand"><Brand /></Link>
      {selected && <span className="institution-label" data-page={labels[section]}><span className="workspace-crumb">Campus workspace / {labels[section]}</span>
        {/* ID-011: the college's own logo, served only to its members, beside its short name (or full name). */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {branding?.logo_version && <img className="college-logo" src={`/college-logo?${query}&v=${branding.logo_version}`} alt="College logo" width={32} height={32} />}
        <span title={branding?.short_name ? selected.name : undefined}>{branding?.short_name || selected.name}</span> <span className="institution-role">· {roleLabels[selected.role]}</span></span>}
      {current && <GlobalSearch institution={current.institution} role={current.role} />}
      <div className="account-tools">
        <PhoneMoreSlot>
        {options.length > 1 && <form action={chooseWorkspace} className="workspace-form">
          <label><span className="sr-only">Workspace</span>
            <select name="workspace" defaultValue={query} key={query}>
              {options.map(option => {
                const value = new URLSearchParams({ institution: option.id, role: option.role }).toString();
                return <option key={value} value={value}>{option.name} · {roleLabels[option.role]}</option>;
              })}
            </select>
          </label>
          <button className="button secondary">Switch</button>
        </form>}
        <InstallApp />
        <ThemePicker initial={themePreference(cookieJar.get("nexus_theme")?.value)} />
        <span className="account-name">{user.name}</span>
        </PhoneMoreSlot>
        <form action={signOut} className="sign-out-form"><button className="button secondary sign-out">Sign out</button></form>
      </div>
    </header>
    {current && <WorkspaceNavigation role={roleLabels[current.role]} items={destinations.map(destination => ({
      href: `${destination}?${query}`,
      label: labels[destination],
      icon: icons[destination],
      active: destination === section,
    }))} />}
    <main className="app-main" id="main" tabIndex={-1}><InstallBanner />{children}</main>
  </div>;
}
