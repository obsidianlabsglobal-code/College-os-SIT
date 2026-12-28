"use client";

import { useClientReady } from "./experience/use-client-ready";

import { Icon } from "./experience/workspace-icon";
import type { ComponentProps } from "react";
import Link from "next/link";
import { useId, useRef, useState } from "react";
import type { Area } from "../lib/areas";
import { openAsk } from "./search/ask-anywhere";

type Destination = { href: string; label: string; short?: string; icon: ComponentProps<typeof Icon>["name"]; area: Area; active: boolean; badge?: number; badgeLabel?: string; hint?: string };
export type NavigationGroup = { name: string; items: Destination[] };
/** The one big button a role's menu opens with (8 Dec): teachers get "Take attendance". */
type MenuAction = { href: string; label: string; hint: string; active?: boolean };

function DestinationLink({ item, secondary = false, compact = false, onNavigate }: {
  item: Destination; secondary?: boolean; compact?: boolean; onNavigate?: () => void;
}) {
  // The count is the link's description, so its name stays the page name ("Notices") for voice control and tests.
  const described = useId(), hinted = useId();
  // The hint is the link's description, not part of its name, so "Cases" stays "Cases" for voice control and tests.
  const describedBy = [item.hint && !compact ? hinted : "", item.badge ? described : ""].filter(Boolean).join(" ") || undefined;
  return <Link href={item.href} aria-current={item.active ? "page" : undefined} aria-describedby={describedBy}
    className={secondary ? "nav-secondary" : undefined} data-area={item.area} onNavigate={onNavigate}>
    <i className="nx-tile"><Icon name={item.icon} /></i><span className="nx-link-text">{item.short && compact && !secondary ? <><span className="nx-long">{item.label}</span><span className="nx-short" aria-hidden="true">{item.short}</span></> : <span>{item.label}</span>}
      {item.hint && !compact && <span className="nx-hint" id={hinted} aria-hidden="true">{item.hint}</span>}</span>
    {item.badge ? <span className="nx-badge" data-unread={item.badge} aria-hidden="true">{item.badge > 99 ? "99+" : item.badge}
      <span className="sr-only" id={described}>{item.badge} {item.badgeLabel ?? "unread"}</span></span> : null}
  </Link>;
}

/** One group of pages, closed until it is needed; the group of the page that is open now starts open. A plain disclosure, so it works
 * before the page's scripts load. A count waiting inside (people to approve) shows on the closed group too. */
function Group({ group, compact, onNavigate }: { group: NavigationGroup; compact?: boolean; onNavigate?: () => void }) {
  // A group is known by its first page's icon and colour; the one that holds the settings by the settings'.
  const face = group.items.find(item => item.icon === "gear") ?? group.items[0];
  const waiting = group.items.reduce((n, item) => n + (item.badge ?? 0), 0);
  return <details className="nx-nav-group" open={group.items.some(item => item.active) || undefined}>
    <summary data-area={face.area}><i className="nx-tile"><Icon name={face.icon} /></i><span>{group.name}</span>{waiting > 0 && <span className="nx-badge">{waiting > 99 ? "99+" : waiting}<span className="sr-only"> waiting</span></span>}
      <Icon name="chevron" size={16} /></summary>
    <div className={compact ? "nx-nav-links" : "nx-sheet-grid"}>{group.items.map(item =>
      <DestinationLink key={item.href} item={item} secondary compact={compact} onNavigate={onNavigate} />)}</div>
  </details>;
}

// The menu (28 Dec): the few pages used every day, then at most six named groups (lib/workspace-menu.ts). Laptops keep it in the side
// rail; phones show the everyday pages in the dock and the groups in the More sheet. "Ask or search" at the top (Ctrl K) finds all of them.
export function WorkspaceNavigation({ role, dock, groups, action }: { role: string; dock: Destination[]; groups: NavigationGroup[]; action?: MenuAction }) {
  const ready = useClientReady();
  const [collapsed, setCollapsed] = useState(false);
  const sheet = useRef<HTMLDialogElement>(null);
  const close = () => sheet.current?.close();
  return <div className="app-sidebar" data-collapsed={collapsed}>
    <nav id="workspace-navigation" aria-label="Campus workflows">
      {action && <Link className="nx-menu-action" href={action.href} aria-current={action.active ? "page" : undefined}><Icon name="check" size={22} /><span>{action.label}</span></Link>}
      {dock.map(item => <DestinationLink key={item.href} item={item} compact />)}
      {groups.map(group => <Group key={group.name} group={group} compact />)}
      <button type="button" className="more-trigger" aria-haspopup="dialog" disabled={!ready}
        data-current={groups.some(g => g.items.some(item => item.active))} onClick={() => sheet.current?.showModal()}>
        <i className="nx-tile" aria-hidden="true"><span className="nx-more-dots"><b /><b /><b /></span></i>More
      </button>
    </nav>
    <div className="nx-rail-tools">
      <button className="button secondary sidebar-toggle nx-collapse" type="button" aria-controls="workspace-navigation"
        aria-expanded={!collapsed} disabled={!ready} onClick={() => setCollapsed(value => !value)}>
        {collapsed ? "Show navigation" : "Hide navigation"}
      </button>
    </div>
    <dialog ref={sheet} aria-labelledby="workspace-menu-title" className="workspace-sheet">
      <div className="row spread nx-sheet-head"><h2 id="workspace-menu-title">{role} menu</h2>
        <form method="dialog"><button className="button secondary">Close</button></form></div>
      {action && <Link className="nx-menu-action nx-sheet-action" href={action.href} onNavigate={close}>
        <Icon name="check" size={24} /><span className="nx-link-text"><span>{action.label}</span><span className="nx-hint" aria-hidden="true">{action.hint}</span></span></Link>}
      <button type="button" className="button secondary nx-sheet-find" onClick={() => { close(); openAsk(); }}><Icon name="search" size={18} />Ask or search</button>
      {/* The sheet and the finder are closed until pressed, so their links are drawn once scripts run and never sent twice. */}
      <nav aria-label="More workflows" className="nx-sheet-nav">{ready && groups.map(group => <Group key={group.name} group={group} onNavigate={close} />)}</nav>
    </dialog>
  </div>;
}
