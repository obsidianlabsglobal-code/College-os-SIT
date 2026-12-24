import { cookies } from "next/headers";
import { Brand } from "./experience/brand";
import { ThemePicker } from "./experience/theme";
import { InstallApp } from "./experience/app-shell";
import { GlobalSearch } from "./experience/global-search";
import { PhoneMoreSlot } from "./experience/phone-more-slot";
import { InstallBanner } from "./experience/install-banner";
import { themePreference } from "./experience/theme-preference";
import { Icon } from "./experience/workspace-icon";
import { ForgetDraftsOnSignOut, StatusMorph, TabGlide } from "./experience/ui-kit";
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
import { unreadNotices } from "../lib/connected";
import { pendingStudentCount } from "../lib/student-admission";
import { pendingStaffCount } from "../lib/staff-join";
import { redirect } from "next/navigation";

export const roleLabels = {
  student: "Student",
  faculty: "Faculty",
  hod: "Department head",
  admin: "College office",
  principal: "Principal",
  transport: "Transport office",
  driver: "Driver",
} satisfies Record<Scope["role"], string>;

type Destination = "/academics" | "/materials" | "/activity-points" | "/internships" | "/subjects" | "/marks" | "/results" | "/guardians" | "/aura/agents" | "/learning" | "/search" | "/approvals/students" | "/approvals/staff" | "/transport" | "/outcomes" | "/facilities" | "/careers" | "/sports" | "/settings" | "/support" | "/meetings" | "/decisions" | "/innovation" | "/certificates" | "/groups" | "/profile" | "/work" | "/growth" | "/policies" | "/questions" | "/exams" | "/improvement" | "/accreditation" | "/partnerships" | "/cases" | "/mentoring" | "/calendar" | "/catalog" | "/history" | "/audit" | "/automation" | "/fees" | "/letters" | "/opportunities" | "/" | "/grading" | "/notices" | "/requests" | "/admin" | "/clubverse" | "/aura" | "/timetable" | "/scholarships" | "/procurement" | "/finance" | "/indicators" | "/sustainability" | "/budgets" | "/volunteering" | "/help" | "/leave";
const labels: Record<Destination, string> = {
  "/academics": "My academics",
  "/materials": "Study materials",
  "/activity-points": "Activity points",
  "/internships": "Internships and projects",
  "/subjects": "Class subjects",
  "/marks": "Internal marks",
  "/results": "Results and SGPA",
  "/guardians": "Guardian access",
  "/fees": "Fees & dues", "/finance": "Finance",
  "/opportunities": "Opportunities",
  "/": "Today",
  "/timetable": "Timetable",
  "/letters": "Letter drafts",
  "/grading": "Check work",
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
  "/approvals/staff": "Staff approvals",
  "/search": "Search",
  "/learning": "My learning",
  "/support": "Support services",
  "/decisions": "Decision simulation",
  "/innovation": "Innovation lab",
  "/indicators": "Cohort indicators",
  "/sustainability": "Resource use",
  "/groups": "Study groups",
  "/profile": "My profile",
  "/questions": "Question bank",
  "/improvement": "Improvement actions",
  "/accreditation": "Accreditation evidence",
  "/partnerships": "Industry partnerships",
  "/catalog": "Course catalog",
  "/admin": "College setup",
  "/scholarships": "Scholarships",
  "/procurement": "Purchase requests",
  "/budgets": "Budgets and spending",
  "/volunteering": "Volunteering",
  "/help": "Help",
  "/leave": "Leave",
};

const icons: Record<Destination, ComponentProps<typeof Icon>["name"]> = {
  "/academics": "grad",
  "/materials": "library", "/activity-points": "award", "/internships": "briefcase", "/subjects": "book", "/marks": "chart", "/results": "grade", "/": "home", "/timetable": "calendar", "/transport": "bus", "/notices": "notice", "/aura": "spark", "/aura/agents": "cpu",
  "/work": "inbox", "/grading": "grade", "/calendar": "clock", "/learning": "learn", "/history": "history", "/catalog": "library",
  "/exams": "exam", "/questions": "question", "/groups": "people", "/mentoring": "mentor", "/certificates": "award",
  "/outcomes": "target", "/clubverse": "hash", "/sports": "trophy", "/volunteering": "heart", "/careers": "briefcase",
  "/opportunities": "compass", "/facilities": "building", "/scholarships": "grad", "/requests": "send", "/cases": "folder",
  "/support": "buoy", "/letters": "mail", "/fees": "wallet", "/finance": "rupee", "/guardians": "shield",
  "/approvals/students": "usercheck", "/approvals/staff": "usercheck", "/admin": "sliders", "/automation": "bolt", "/audit": "scroll", "/indicators": "chart",
  "/sustainability": "leaf", "/budgets": "pie", "/procurement": "cart", "/accreditation": "badge", "/improvement": "trend",
  "/partnerships": "link", "/growth": "flask", "/decisions": "branch", "/innovation": "flask", "/meetings": "video", "/policies": "scale",
  "/profile": "user", "/settings": "gear", "/search": "search", "/help": "help", "/leave": "clock",
};

// NEXUS Ink (4 Dec): the menu is grouped, so 25 to 40 destinations read as five short lists instead of one long one.
type Group = "Daily" | "Learning" | "Campus life" | "Services" | "Office and insight" | "You";
// Plain names a first-time user recognises (8 Dec). The keys stay; only what people read changes.
const groupNames: Record<Group, string> = { "Daily": "Every day", "Learning": "Marks and learning", "Campus life": "Campus life",
  "Services": "Requests and help", "Office and insight": "Office", "You": "You and settings" };
const groupOf: Record<Destination, Group> = {
  "/academics": "Learning",
  "/materials": "Learning", "/activity-points": "Learning", "/internships": "Learning",
  "/subjects": "Learning", "/marks": "Learning", "/results": "Learning",
  "/": "Daily", "/timetable": "Daily", "/transport": "Daily", "/notices": "Daily", "/aura": "Daily", "/work": "Daily",
  "/grading": "Daily", "/calendar": "Daily", "/approvals/students": "Daily", "/approvals/staff": "Daily",
  "/learning": "Learning", "/history": "Learning", "/catalog": "Learning", "/exams": "Learning", "/questions": "Learning",
  "/groups": "Learning", "/mentoring": "Learning", "/certificates": "Learning", "/outcomes": "Learning",
  "/clubverse": "Campus life", "/sports": "Campus life", "/volunteering": "Campus life", "/careers": "Campus life",
  "/opportunities": "Campus life", "/facilities": "Campus life", "/scholarships": "Campus life",
  "/requests": "Services", "/cases": "Services", "/support": "Services", "/letters": "Services", "/fees": "Services",
  "/finance": "Services", "/guardians": "Services", "/meetings": "Services", "/leave": "Services",
  "/admin": "Office and insight", "/automation": "Office and insight", "/audit": "Office and insight",
  "/indicators": "Office and insight", "/sustainability": "Office and insight", "/budgets": "Office and insight",
  "/procurement": "Office and insight", "/accreditation": "Office and insight", "/improvement": "Office and insight",
  "/partnerships": "Office and insight", "/growth": "Office and insight", "/decisions": "Office and insight", "/innovation": "Office and insight",
  "/policies": "Office and insight", "/aura/agents": "Office and insight",
  "/profile": "You", "/settings": "You", "/search": "You", "/help": "You",
};

// One plain line under each menu item (8 Dec), so anyone can tell what a page is for before opening it.
const hints: Record<Destination, string> = {
  "/academics": "Attendance, marks, work and exams for each subject",
  "/materials": "Notes, slides and question papers for each subject",
  "/activity-points": "AICTE points VTU needs for the degree", "/internships": "Internship, mini project and final-year project",
  "/": "Your day at a glance", "/timetable": "Your classes this week", "/transport": "Your bus and pickup stop",
  "/notices": "Messages from your college", "/aura": "Ask a question about your studies", "/aura/agents": "Assistants that help the office",
  "/work": "Things waiting for you to do", "/grading": "Check and mark what students submitted", "/calendar": "Dates, events and deadlines",
  "/approvals/students": "Students asking to join, waiting for a yes", "/approvals/staff": "Staff asking to join, waiting for a yes",
  "/learning": "Your goals, notes and study plan", "/history": "Your past marks and feedback", "/catalog": "All courses in the college",
  "/exams": "Exam dates, rooms and hall details", "/questions": "Questions saved for tests", "/groups": "Study with classmates",
  "/mentoring": "Mentors, mentees and their notes", "/certificates": "Certificates you earned", "/outcomes": "What each course should teach",
  "/subjects": "Subjects taught in each class", "/marks": "Internal assessment marks, subject by subject", "/results": "Your VTU grades, SGPA and CGPA",
  "/clubverse": "Clubs and campus groups", "/sports": "Teams, matches and practice", "/volunteering": "Ways to help and hours served",
  "/careers": "Jobs, internships and placement", "/opportunities": "Events, competitions and programmes", "/facilities": "Book rooms and labs, borrow books",
  "/scholarships": "Scholarships you can apply for",
  "/requests": "Ask the office for something", "/cases": "Problems you reported and their replies", "/support": "Help and counselling services",
  "/letters": "Write a letter to the office", "/fees": "What you have paid and still owe", "/finance": "Payments and receipts",
  "/guardians": "What parents can see", "/meetings": "Plan meetings and note what was agreed", "/leave": "Ask for leave and see replies",
  "/admin": "Departments, classes, subjects and staff", "/automation": "Messages and jobs the app runs by itself", "/audit": "Who changed what, and when",
  "/indicators": "Key numbers for each class and term", "/sustainability": "Electricity, water and waste", "/budgets": "Money planned and spent",
  "/procurement": "Ask to buy something", "/accreditation": "Proof for inspections", "/improvement": "Fixes with an owner and a date",
  "/partnerships": "Agreements with companies", "/growth": "Research and funding", "/decisions": "Try a rule change before making it", "/innovation": "New ways of working, compared with today",
  "/policies": "College rules in force",
  "/profile": "What others can see about you", "/settings": "Alerts, text size and language", "/search": "Find a person, class or record",
  "/help": "How to use NEXUS, step by step",
};

// The transport module (codex/transport) owns app/transport; show its link once that page exists, so no build links to a 404.
// The transport module is built (app/transport). A file check at runtime is unreliable on Vercel, where source files are not shipped.
export const transportBuilt = true;

// Live pilot (7 Dec): each role's dock (at most four places plus More) and menu hold only pages that work on a real
// department's records from day one. Every other page the role may open stays reachable under "More pages" in the More sheet
// and in Find a page (Ctrl K), and by its address; nothing is removed.
const plans: Record<Scope["role"], { dock: Destination[]; menu: Destination[] }> = {
  student: { dock: ["/", "/timetable", "/materials", "/notices"], menu: ["/academics", "/marks", "/results", "/activity-points", "/internships", "/learning", "/history", "/requests", "/cases", "/transport", "/profile", "/search", "/settings", "/help"] },
  faculty: { dock: ["/", "/timetable", "/notices", "/marks"], menu: ["/materials", "/grading", "/work", "/approvals/students", "/activity-points", "/internships", "/mentoring", "/cases", "/meetings", "/leave", "/search", "/settings", "/help"] },
  hod: { dock: ["/", "/timetable", "/notices", "/approvals/students"], menu: ["/materials", "/subjects", "/marks", "/activity-points", "/internships", "/work", "/cases", "/meetings", "/leave", "/search", "/settings", "/help"] },
  principal: { dock: ["/", "/notices", "/work"], menu: ["/materials", "/timetable", "/cases", "/meetings", "/leave", "/automation", "/search", "/settings", "/help"] },
  admin: { dock: ["/", "/approvals/students", "/admin", "/notices"], menu: ["/materials", "/approvals/staff", "/subjects", "/timetable", "/mentoring", "/requests", "/work", "/leave", "/cases", "/automation", "/audit", "/search", "/settings", "/help"] },
  transport: { dock: ["/", "/transport", "/cases", "/notices"], menu: ["/aura/agents", "/support", "/settings", "/help"] },
  driver: { dock: ["/", "/transport", "/cases", "/notices"], menu: ["/support", "/settings", "/help"] },
};

export async function Chrome({ user, current, section = "/", title, children, skipConsent = false }: {
  user: { id: string; name: string; email?: string };
  current: Scope | null;
  section?: Destination;
  /** The header's page name when it is not the menu section's own name (a course or an assignment page). */
  title?: string;
  children: ReactNode;
  skipConsent?: boolean;
}) {
  // A college that requires the privacy notice shows it before any workspace page. Asked alongside the menu's own reads
  // (one round trip, not two); the redirect still happens before anything renders.
  const [needsConsent, options, cookieJar, chosen, branding, unread, studentsWaiting, staffWaiting] = await Promise.all([
    current && !skipConsent ? consentNeeded(current) : false, workspaces(user.id), cookies(), current ? preferences(current) : null,
    current ? collegeBranding(current) : null, current ? unreadNotices(current) : 0,
    // Waiting join requests badge the approvals link for each approver: a teacher's own sections, the HOD's department, the
    // office's college (the same rule as the approvals list; other roles count 0).
    current ? pendingStudentCount(current) : 0, current ? pendingStaffCount(current) : 0]);
  if (current && needsConsent) redirect(`/consent?${workspaceQuery(current)}`);
  const selected = options.find(option => option.id === current?.institution && option.role === current.role);
  const query = current ? workspaceQuery(current) : "";
  const home = query ? `/?${query}` : "/";
  const destinations: Destination[] = current?.role === "faculty" ? ["/", "/grading", "/notices"] : ["/", "/notices"];
  if (current && ["student", "faculty", "admin", "hod", "principal"].includes(current.role)) destinations.splice(1, 0, "/timetable");
  if (current && ["student", "faculty", "admin"].includes(current.role)) destinations.push("/clubverse");
  if (current?.role === "student" || current?.role === "admin") destinations.push("/requests");
  if (current?.role === "student" || current?.role === "admin") destinations.push("/opportunities");
  if (current?.role === "admin") destinations.push("/admin");
  if (current?.role === "admin" || current?.role === "principal") destinations.push("/automation");
  if (current?.role === "admin") destinations.push("/audit");
  if (current?.role === "student") destinations.push("/academics", "/results", "/history", "/learning");
  if (current && ["student", "faculty", "hod", "admin", "principal"].includes(current.role)) destinations.push("/materials", "/activity-points", "/internships");
  if (current?.role === "student" || current?.role === "faculty") destinations.push("/calendar");
  if (current) destinations.push("/catalog");
  if (current && ["student", "faculty", "admin"].includes(current.role)) destinations.push("/mentoring");
  // GU-001 to GU-011: the office's switch and checks, a student's guardian links and grants, a teacher's guardian messages.
  if (current && ["student", "faculty", "hod", "admin"].includes(current.role)) destinations.push("/guardians");
  if (current) destinations.push("/cases", "/exams");
  if (current && ["student", "faculty", "hod"].includes(current.role)) destinations.push("/marks");
  if (current && current.role !== "student") destinations.push("/improvement");
  if (current && ["hod", "admin", "principal"].includes(current.role)) destinations.push("/accreditation");
  if (current && current.role !== "student") destinations.push("/partnerships");
  if (current?.role === "faculty") destinations.push("/questions", "/approvals/students");
  if (current?.role === "hod" || current?.role === "admin") destinations.push("/approvals/students");
  if (current?.role === "admin") destinations.push("/approvals/staff");
  if (current?.role === "hod" || current?.role === "admin") destinations.push("/subjects");
  if (current && ["faculty", "hod", "principal", "admin"].includes(current.role)) destinations.push("/growth");
  if (current) destinations.push("/policies");
  if (current?.role === "student" || current?.role === "faculty") destinations.push("/aura");
  if (current && ["student", "faculty", "admin", "principal"].includes(current.role)) destinations.push("/aura/agents");

  if (current && current.role !== "student") destinations.splice(1, 0, "/work");
  if (current?.role === "student") destinations.push("/groups", "/profile");
  if (current && current.role !== "student") destinations.push("/meetings");
  if (current && ["faculty", "hod", "principal", "admin"].includes(current.role)) destinations.push("/leave");
  if (current?.role === "principal" || current?.role === "hod") destinations.push("/decisions");
  if (current && ["hod", "admin", "principal"].includes(current.role)) destinations.push("/innovation");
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
  // Transport stays in the menu for students, teachers, the principal and the transport team, with or without a published bus
  // route (the page says when no route is published yet). The office and HOD have no Transport page (it answers 404), so their
  // menus leave it out; the office adds transport staff under College setup.
  const shown = current && (current.role === "admin" || current.role === "hod") ? destinations.filter(d => d !== "/transport") : destinations;
  const plan = current ? plans[current.role] : null;
  const ordered = plan ? [...plan.dock.filter(d => shown.includes(d)), ...shown.filter(d => !plan.dock.includes(d))] : shown;

  const initials = user.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? "").join("") || "·";
  const colleges = new Set(options.map(option => option.id)).size;
  const collegeName = selected ? (branding?.short_name || selected.name) : null;
  const signOutForm = (place: "rail" | "top") => <form action={signOut} className={`sign-out-form sign-out-${place}`} data-sign-out>
    <button className="button secondary sign-out" aria-label="Sign out"><Icon name="logout" size={18} /><span>Sign out</span></button>
  </form>;

  return <div className={current ? "app-shell" : "app-shell app-shell-single"} data-text={chosen?.large_text ? "large" : undefined} data-motion={chosen?.reduced_motion ? "reduce" : undefined}>
    <aside className="nx-rail" aria-label="NEXUS">
      <Link href={home} className="brand"><Brand /></Link>
      {current && <WorkspaceNavigation role={roleLabels[current.role]}
        action={current.role === "faculty" ? { href: `/attendance?institution=${current.institution}`, label: "Take attendance", hint: "Mark who is present in your class" } : undefined}
        items={ordered.map(destination => ({
        href: `${destination}?${query}`,
        label: labels[destination],
        icon: icons[destination],
        group: groupNames[groupOf[destination]],
        hint: hints[destination],
        active: destination === section,
        tier: plan?.dock.includes(destination) ? "dock" as const : !plan || plan.menu.includes(destination) ? "menu" as const : "more" as const,
        badge: destination === "/notices" ? unread : destination === "/approvals/students" ? studentsWaiting : destination === "/approvals/staff" ? staffWaiting : undefined,
        badgeLabel: destination.startsWith("/approvals/") ? "waiting" : undefined,
      }))} />}
      <div className="nx-account">
        <PhoneMoreSlot>
          <div className="nx-person"><span className="nx-avatar" aria-hidden="true">{initials}</span>
            <span className="nx-person-text"><span className="account-name">{user.name}</span>
              {selected && <span className="nx-person-role">{roleLabels[selected.role]}</span>}</span></div>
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
        </PhoneMoreSlot>
        {signOutForm("rail")}
      </div>
    </aside>
    <div className="nx-stage">
      <header className="app-top">
        {selected && <span className="institution-label" data-page={title ?? labels[section]}>
          <span className="workspace-crumb" title={title ?? labels[section]}><span>{title ?? labels[section]}</span></span>
          {/* ID-011: the college's own logo, served only to its members, beside its short name (or full name). */}
          <span className="nx-college">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {branding?.logo_version && <img className="college-logo" src={`/college-logo?${query}&v=${branding.logo_version}`} alt="College logo" width={32} height={32} />}
            <span className="nx-college-name" title={branding?.short_name ? selected.name : undefined}>{collegeName}</span> <span className="institution-role">· {roleLabels[selected.role]}</span>
          </span></span>}
        {current && <GlobalSearch institution={current.institution} role={current.role} />}
        <div className="account-tools">{signOutForm("top")}</div>
      </header>
      {/* Bible p13 role carousel: an account with two or more roles switches with one tap, through the same switch as the
          Workspace list (each chip is a plain form, so it works before the page's scripts load). */}
      {options.length > 1 && <nav className="nx-roles" aria-label="Your roles">
        {options.map(option => {
          const value = new URLSearchParams({ institution: option.id, role: option.role }).toString();
          const name = colleges > 1 ? `${roleLabels[option.role]} · ${option.name}` : roleLabels[option.role];
          return option.id === current?.institution && option.role === current.role
            ? <span key={value} className="nx-role-chip" aria-current="true">{name}</span>
            : <form key={value} action={chooseWorkspace} className="nx-role-form">
              <input type="hidden" name="workspace" value={value} /><button className="nx-role-chip">{name}</button></form>;
        })}
      </nav>}
      <ForgetDraftsOnSignOut /><StatusMorph /><TabGlide />
      <main className="app-main" id="main" tabIndex={-1}><InstallBanner />{children}</main>
    </div>
  </div>;
}
