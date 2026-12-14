"use client";

import { useClientReady } from "./experience/use-client-ready";
import { findWorkspacePages } from "../lib/workspace-page-search";

import { Icon } from "./experience/workspace-icon";
import type { ComponentProps } from "react";
import Link from "next/link";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/** tier: "dock" places (phones show them in the dock), "menu" pages (laptop rail and the More sheet), and "more" pages that are
 * not part of the day-to-day menu yet (only in the More sheet's "More pages" list and in Find a page). Without a tier the first
 * four are the dock. */
type Destination = { href: string; label: string; icon: ComponentProps<typeof Icon>["name"]; group?: string; active: boolean;
  tier?: "dock" | "menu" | "more"; badge?: number; badgeLabel?: string; hint?: string };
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

/** Splits the secondary destinations into their groups, keeping each group's order. */
function grouped(items: Destination[]) {
  const groups = new Map<string, Destination[]>();
  for (const item of items) {
    const key = item.group ?? "More";
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.entries()];
}

// NEXUS Ink (4 Dec): laptops show the four main places, then every other destination in short labelled groups.
// Phones show the four main places in the dock and the rest, grouped, in the More sheet.
export function WorkspaceNavigation({ role, items, action }: { role: string; items: Destination[]; action?: MenuAction }) {
  const ready = useClientReady();
  const [collapsed, setCollapsed] = useState(false);
  const sheet = useRef<HTMLDialogElement>(null);
  const palette = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState("");
  const router = useRouter();
  const tiered = items.some(item => item.tier);
  const primary = tiered ? items.filter(item => item.tier === "dock") : items.slice(0, 4);
  const secondary = tiered ? items.filter(item => item.tier === "menu") : items.slice(4);
  const later = items.filter(item => item.tier === "more");
  const sections = grouped(secondary);
  const matches = findWorkspacePages(items, search);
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
      {primary.map(item => <DestinationLink key={item.href} item={item} compact />)}
      {sections.map(([group, list]) => <Fragment key={group}>
        <p className="nx-group" aria-hidden="true">{group}</p>
        {list.map(item => <DestinationLink key={item.href} item={item} secondary compact />)}
      </Fragment>)}
      {later.length > 0 && <button type="button" className="nx-all-pages" aria-haspopup="dialog" disabled={!ready}
        onClick={() => sheet.current?.showModal()}><span className="nx-more-dots" aria-hidden="true"><i /><i /><i /></span>More pages</button>}
      <button type="button" className="more-trigger" aria-haspopup="dialog" disabled={!ready}
        data-current={[...secondary, ...later].some(item=>item.active)} onClick={() => sheet.current?.showModal()}>
        <span className="nx-more-dots" aria-hidden="true"><i /><i /><i /></span>More
      </button>
    </nav>
    <dialog ref={sheet} aria-labelledby="workspace-menu-title" className="workspace-sheet">
      <div className="row spread nx-sheet-head"><h2 id="workspace-menu-title">{role} menu</h2>
        <form method="dialog"><button className="button secondary">Close</button></form></div>
      {action && <Link className="nx-menu-action nx-sheet-action" href={action.href} onNavigate={() => sheet.current?.close()}>
        <Icon name="check" size={24} /><span className="nx-link-text"><span>{action.label}</span><span className="nx-hint" aria-hidden="true">{action.hint}</span></span></Link>}
      <button type="button" className="button secondary nx-sheet-find" onClick={openPalette}><Icon name="search" size={18} />Find a page</button>
      {secondary.length + later.length > 0 && <nav aria-label="More workflows" className="nx-sheet-nav">{sections.map(([group, list]) =>
        <section key={group} className="nx-sheet-group"><h3>{group}</h3>
          <div className="nx-sheet-grid">{list.map(item =>
            <DestinationLink key={item.href} item={item} onNavigate={() => sheet.current?.close()} />)}</div>
        </section>)}
        {later.length > 0 && <section className="nx-sheet-group nx-sheet-later"><h3>More pages</h3>
          <p className="meta">Additional pages outside the everyday menu. Some may need college setup, approval or a connected service.</p>
          <div className="nx-sheet-grid">{later.map(item =>
            <DestinationLink key={item.href} item={item} onNavigate={() => sheet.current?.close()} />)}</div>
        </section>}</nav>}
      <div id="more-account" className="more-account" />
    </dialog>
    <dialog ref={palette} aria-labelledby="palette-title" className="workspace-sheet palette">
      <div className="row spread"><h2 id="palette-title">Find a page</h2>
        <form method="dialog"><button className="button secondary">Close</button></form></div>
      <form role="search" onSubmit={event => { event.preventDefault(); if (matches[0]) { palette.current?.close(); router.push(matches[0].href); } }}>
        <label>Page name<input placeholder="Try bus, marks or course notes" type="search" value={search} autoFocus autoComplete="off" aria-controls="palette-results"
          onChange={event => setSearch(event.target.value)} /></label>
      </form>
      <nav id="palette-results" aria-label="Matching pages">{matches.length ? matches.map(item =>
        <DestinationLink key={item.href} item={item} onNavigate={() => palette.current?.close()} />) : <p className="empty-state">No page matches “{search}”.</p>}</nav>
    </dialog>
  </div>;
}
