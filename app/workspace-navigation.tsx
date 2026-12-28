"use client";

import { useClientReady } from "./experience/use-client-ready";
import { findWorkspacePages } from "../lib/workspace-page-search";

import { Icon } from "./experience/workspace-icon";
import type { ComponentProps } from "react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Destination = { href: string; label: string; icon: ComponentProps<typeof Icon>["name"]; active: boolean; badge?: number; badgeLabel?: string; hint?: string };
export type NavigationGroup = { name: string; items: Destination[] };
/** The one big button a role's menu opens with (8 Dec): teachers get "Take attendance". */
type MenuAction = { href: string; label: string; hint: string };

function DestinationLink({ item, secondary = false, compact = false, onNavigate }: {
  item: Destination; secondary?: boolean; compact?: boolean; onNavigate?: () => void;
}) {
  // The count is the link's description, so its name stays the page name ("Notices") for voice control and tests.
  const described = useId(), hinted = useId();
  // The hint is the link's description, not part of its name, so "Cases" stays "Cases" for voice control and tests.
  const describedBy = [item.hint && !compact ? hinted : "", item.badge ? described : ""].filter(Boolean).join(" ") || undefined;
  return <Link href={item.href} aria-current={item.active ? "page" : undefined} aria-describedby={describedBy}
    className={secondary ? "nav-secondary" : undefined} onNavigate={onNavigate}>
    <Icon name={item.icon} /><span className="nx-link-text"><span>{item.label}</span>
      {item.hint && !compact && <span className="nx-hint" id={hinted} aria-hidden="true">{item.hint}</span>}</span>
    {item.badge ? <span className="nx-badge" data-unread={item.badge} aria-hidden="true">{item.badge > 99 ? "99+" : item.badge}
      <span className="sr-only" id={described}>{item.badge} {item.badgeLabel ?? "unread"}</span></span> : null}
  </Link>;
}

/** One group of pages, closed until it is needed; the group of the page that is open now starts open. A plain disclosure, so it works
 * before the page's scripts load. A count waiting inside (people to approve) shows on the closed group too. */
function Group({ group, compact, onNavigate }: { group: NavigationGroup; compact?: boolean; onNavigate?: () => void }) {
  const waiting = group.items.reduce((n, item) => n + (item.badge ?? 0), 0);
  return <details className="nx-nav-group" open={group.items.some(item => item.active) || undefined}>
    <summary><span>{group.name}</span>{waiting > 0 && <span className="nx-badge">{waiting > 99 ? "99+" : waiting}<span className="sr-only"> waiting</span></span>}
      <Icon name="chevron" size={16} /></summary>
    <div className={compact ? "nx-nav-links" : "nx-sheet-grid"}>{group.items.map(item =>
      <DestinationLink key={item.href} item={item} secondary compact={compact} onNavigate={onNavigate} />)}</div>
  </details>;
}

// The menu (28 Dec): the few pages used every day, then at most six named groups (lib/workspace-menu.ts). Laptops keep it in the side
// rail; phones show the everyday pages in the dock and the groups in the More sheet. "Find a page" (Ctrl K) searches all of them.
export function WorkspaceNavigation({ role, dock, groups, action }: { role: string; dock: Destination[]; groups: NavigationGroup[]; action?: MenuAction }) {
  const ready = useClientReady();
  const [collapsed, setCollapsed] = useState(false);
  const sheet = useRef<HTMLDialogElement>(null);
  const palette = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState("");
  const router = useRouter();
  const matches = findWorkspacePages([...dock, ...groups.flatMap(g => g.items.map(item => ({ ...item, group: g.name })))], search);
  const close = () => sheet.current?.close();
  const openPalette = () => { sheet.current?.close(); setSearch(""); palette.current?.showModal(); };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openPalette(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return <div className="app-sidebar" data-collapsed={collapsed}>
    <div className="nx-rail-tools">
      <button className="button secondary sidebar-toggle" type="button" aria-haspopup="dialog" aria-keyshortcuts="Control+K"
        disabled={!ready} onClick={openPalette}><Icon name="search" size={16} /><span>Find a page</span> <kbd>Ctrl K</kbd></button>
      <button className="button secondary sidebar-toggle nx-collapse" type="button" aria-controls="workspace-navigation"
        aria-expanded={!collapsed} disabled={!ready} onClick={() => setCollapsed(value => !value)}>
        {collapsed ? "Show navigation" : "Hide navigation"}
      </button>
    </div>
    <nav id="workspace-navigation" aria-label="Campus workflows">
      <p className="sidebar-role">{role}</p>
      {action && <Link className="nx-menu-action" href={action.href}><Icon name="check" size={22} /><span>{action.label}</span></Link>}
      {dock.map(item => <DestinationLink key={item.href} item={item} compact />)}
      {groups.map(group => <Group key={group.name} group={group} compact />)}
      <button type="button" className="more-trigger" aria-haspopup="dialog" disabled={!ready}
        data-current={groups.some(g => g.items.some(item => item.active))} onClick={() => sheet.current?.showModal()}>
        <span className="nx-more-dots" aria-hidden="true"><i /><i /><i /></span>More
      </button>
    </nav>
    <dialog ref={sheet} aria-labelledby="workspace-menu-title" className="workspace-sheet">
      <div className="row spread nx-sheet-head"><h2 id="workspace-menu-title">{role} menu</h2>
        <form method="dialog"><button className="button secondary">Close</button></form></div>
      {action && <Link className="nx-menu-action nx-sheet-action" href={action.href} onNavigate={close}>
        <Icon name="check" size={24} /><span className="nx-link-text"><span>{action.label}</span><span className="nx-hint" aria-hidden="true">{action.hint}</span></span></Link>}
      <button type="button" className="button secondary nx-sheet-find" onClick={openPalette}><Icon name="search" size={18} />Find a page</button>
      {/* The sheet and the finder are closed until pressed, so their links are drawn once scripts run and never sent twice. */}
      <nav aria-label="More workflows" className="nx-sheet-nav">{ready && groups.map(group => <Group key={group.name} group={group} onNavigate={close} />)}</nav>
      <div id="more-account" className="more-account" />
    </dialog>
    <dialog ref={palette} aria-labelledby="palette-title" className="workspace-sheet palette">
      <div className="row spread"><h2 id="palette-title">Find a page</h2>
        <form method="dialog"><button className="button secondary">Close</button></form></div>
      <form role="search" onSubmit={event => { event.preventDefault(); if (matches[0]) { palette.current?.close(); router.push(matches[0].href); } }}>
        <label>Page name<input placeholder="Try bus, marks or course notes" type="search" value={search} autoFocus autoComplete="off" aria-controls="palette-results"
          onChange={event => setSearch(event.target.value)} /></label>
      </form>
      <nav id="palette-results" aria-label="Matching pages">{!ready ? null : matches.length ? matches.map(item =>
        <DestinationLink key={item.href} item={item} onNavigate={() => palette.current?.close()} />) : <p className="empty-state">No page matches “{search}”.</p>}</nav>
    </dialog>
  </div>;
}
