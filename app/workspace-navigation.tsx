"use client";

import { useClientReady } from "./experience/use-client-ready";

import { Icon } from "./experience/workspace-icon";
import type { ComponentProps } from "react";
import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Destination = { href: string; label: string; icon: ComponentProps<typeof Icon>["name"]; group?: string; active: boolean };

function DestinationLink({ item, secondary = false, onNavigate }: {
  item: Destination; secondary?: boolean; onNavigate?: () => void;
}) {
  return <Link href={item.href} aria-current={item.active ? "page" : undefined}
    className={secondary ? "nav-secondary" : undefined} onNavigate={onNavigate}>
    <Icon name={item.icon} /><span>{item.label}</span>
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
export function WorkspaceNavigation({ role, items }: { role: string; items: Destination[] }) {
  const ready = useClientReady();
  const [collapsed, setCollapsed] = useState(false);
  const sheet = useRef<HTMLDialogElement>(null);
  const palette = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState("");
  const router = useRouter();
  const primary = items.slice(0, 4);
  const secondary = items.slice(4);
  const sections = grouped(secondary);
  const matches = items.filter(item => item.label.toLowerCase().includes(search.trim().toLowerCase()));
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
      {primary.map(item => <DestinationLink key={item.href} item={item} />)}
      {sections.map(([group, list]) => <Fragment key={group}>
        <p className="nx-group" aria-hidden="true">{group}</p>
        {list.map(item => <DestinationLink key={item.href} item={item} secondary />)}
      </Fragment>)}
      <button type="button" className="more-trigger" aria-haspopup="dialog" disabled={!ready}
        data-current={secondary.some(item=>item.active)} onClick={() => sheet.current?.showModal()}>
        <span className="nx-more-dots" aria-hidden="true"><i /><i /><i /></span>More
      </button>
    </nav>
    <dialog ref={sheet} aria-labelledby="workspace-menu-title" className="workspace-sheet">
      <div className="row spread nx-sheet-head"><h2 id="workspace-menu-title">{role} workspace</h2>
        <form method="dialog"><button className="button secondary">Close</button></form></div>
      <button type="button" className="button secondary nx-sheet-find" onClick={openPalette}><Icon name="search" size={18} />Find a page</button>
      {secondary.length > 0 && <nav aria-label="More workflows" className="nx-sheet-nav">{sections.map(([group, list]) =>
        <section key={group} className="nx-sheet-group"><h3>{group}</h3>
          <div className="nx-sheet-grid">{list.map(item =>
            <DestinationLink key={item.href} item={item} onNavigate={() => sheet.current?.close()} />)}</div>
        </section>)}</nav>}
      <div id="more-account" className="more-account" />
    </dialog>
    <dialog ref={palette} aria-labelledby="palette-title" className="workspace-sheet palette">
      <div className="row spread"><h2 id="palette-title">Find a page</h2>
        <form method="dialog"><button className="button secondary">Close</button></form></div>
      <form role="search" onSubmit={event => { event.preventDefault(); if (matches[0]) { palette.current?.close(); router.push(matches[0].href); } }}>
        <label>Page name<input type="search" value={search} autoFocus autoComplete="off" aria-controls="palette-results"
          onChange={event => setSearch(event.target.value)} /></label>
      </form>
      <nav id="palette-results" aria-label="Matching pages">{matches.length ? matches.map(item =>
        <DestinationLink key={item.href} item={item} onNavigate={() => palette.current?.close()} />) : <p className="empty-state">No page matches “{search}”.</p>}</nav>
    </dialog>
  </div>;
}
