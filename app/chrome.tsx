import { cookies } from "next/headers";
import { Brand } from "./experience/brand";
import { ThemePicker } from "./experience/theme";
import { InstallApp } from "./experience/app-shell";
import { AskAnywhere } from "./search/ask-anywhere";
import { PhoneMoreSlot } from "./experience/phone-more-slot";
import { themePreference } from "./experience/theme-preference";
import { Icon } from "./experience/workspace-icon";
import { ForgetDraftsOnSignOut, StatusMorph, TabGlide } from "./experience/ui-kit";
import Link from "next/link";
import type { ReactNode } from "react";
import { signOut } from "./actions/session";
import { WorkspaceNavigation } from "./workspace-navigation";
import { chooseWorkspace } from "./actions/workspace";
import { workspaces, workspaceQuery, type Scope } from "../lib/scope";
import { menuPages, workspaceMenu, type MenuItem, type PagePath } from "../lib/workspace-menu";
import { feesPreviewAvailable } from "../lib/fees-preview";
import { preferences } from "../lib/preferences";
import { roleLabels } from "../lib/role-labels";
import { reportPart } from "../lib/part-failure";
import { shellFacts } from "../lib/shell";
import { pendingStudentCount } from "../lib/student-admission";
import { pendingStaffCount } from "../lib/staff-join";
import { redirect } from "next/navigation";

export { roleLabels };

/** The transport module is part of every build (app/transport); search still asks. */
export const transportBuilt = true;

/** A badge that cannot be counted is left out; the page around it stays. */
const noBadge = (error: unknown) => { reportPart("menu.badge", error); return 0; };

export async function Chrome({ user, current, section = "/", title, children, skipConsent = false, onAction = false, noticesRead = false }: {
  user: { id: string; name: string; email?: string };
  current: Scope | null;
  section?: PagePath;
  /** The header's page name when it is not the menu section's own name (a course or an assignment page). */
  title?: string;
  children: ReactNode;
  skipConsent?: boolean;
  /** This page is the menu's one big button (a teacher's Take attendance), so that button is the current place and no other line is. */
  onAction?: boolean;
  /** Opening this page reads the notices, at the same moment as the menu is counted, so their badge is left out already. */
  noticesRead?: boolean;
}) {
  // A college that requires the privacy notice shows it before any workspace page. Read together with the menu's own facts
  // (lib/shell.ts, one round trip); the redirect still happens before anything renders.
  const [shell, options, cookieJar, chosen, studentsWaiting, staffWaiting] = await Promise.all([current ? shellFacts(current) : null,
    workspaces(user.id), cookies(), current ? preferences(current) : null,
    // Waiting join requests badge the approvals link for each approver: a teacher's own sections, the HOD's department, the
    // office's college (the same rule as the approvals list; other roles count 0).
    current ? pendingStudentCount(current).catch(noBadge) : 0, current ? pendingStaffCount(current).catch(noBadge) : 0]);
  const branding = shell?.branding, unread = noticesRead ? 0 : shell?.unread ?? 0;
  if (current && shell?.consent && !skipConsent) redirect(`/consent?${workspaceQuery(current)}`);
  const selected = options.find(option => option.id === current?.institution && option.role === current.role);
  const query = current ? workspaceQuery(current) : "";
  const home = query ? `/?${query}` : "/";
  // Which pages this role is offered, and in which group: lib/workspace-menu.ts. The office and HOD have no Transport page (it
  // answers 404 for them), so their menus leave it out.
  const menu = current ? workspaceMenu(current.role, query, { fees: feesPreviewAvailable(current, user) }) : null;
  const badges: Partial<Record<PagePath, number>> = { "/notices": unread, "/approvals/students": studentsWaiting, "/approvals/staff": staffWaiting };
  const link = ({ path, href, label, short, icon, hint }: MenuItem) => ({ href, label, short, icon, hint, active: path === section && !onAction,
    badge: badges[path], badgeLabel: path.startsWith("/approvals/") ? "waiting" : undefined });
  const initials = user.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? "").join("") || "·";
  const colleges = new Set(options.map(option => option.id)).size;
  const collegeName = selected ? (branding?.short_name || selected.name) : null;
  const signOutForm = (place: "rail" | "top") => <form action={signOut} className={`sign-out-form sign-out-${place}`} data-sign-out>
    <button className="button secondary sign-out" aria-label="Sign out"><Icon name="logout" size={18} /><span>Sign out</span></button>
  </form>;

  return <div className={current ? "app-shell" : "app-shell app-shell-single"} data-text={chosen?.large_text ? "large" : undefined} data-motion={chosen?.reduced_motion ? "reduce" : undefined}>
    <aside className="nx-rail" aria-label="NEXUS">
      <Link href={home} className="brand"><Brand /></Link>
      {current && menu && <WorkspaceNavigation role={roleLabels[current.role]}
        action={current.role === "faculty" ? { href: `/attendance?institution=${current.institution}`, label: "Take attendance", hint: "Mark who is present in your class", active: onAction } : undefined}
        dock={menu.dock.map(link)} groups={menu.groups.map(g => ({ name: g.name, items: g.items.map(link) }))} />}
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
        {selected && <span className="institution-label" data-page={title ?? menuPages[section].label}>
          <span className="workspace-crumb" title={title ?? menuPages[section].label}><span>{title ?? menuPages[section].label}</span></span>
          {/* ID-011: the college's own logo, served only to its members, beside its short name (or full name). */}
          <span className="nx-college">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {branding?.logo_version && <img className="college-logo" src={`/college-logo?${query}&v=${branding.logo_version}`} alt="College logo" width={32} height={32} />}
            <span className="nx-college-name" title={branding?.short_name ? selected.name : undefined}>{collegeName}</span> <span className="institution-role">· {roleLabels[selected.role]}</span>
          </span></span>}
        {current && <AskAnywhere institution={current.institution} role={current.role} account={current.account} />}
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
      <main className="app-main" id="main" tabIndex={-1}>{children}</main>
    </div>
  </div>;
}
