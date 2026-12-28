import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./experience/workspace-icon";

/** The top of every page: the icon and colour of its part of the college (set by Chrome, drawn in app/nexus.css), its name, one line of
 * context, and at most a few links beside them. The way back is shown only where the menu does not already offer it, so never to Today. */
export function PageHeader({ title, context, parent, actions }: {
  title: ReactNode;
  context?: ReactNode;
  parent?: { href: string; label: string };
  actions?: ReactNode;
}) {
  return <header className="hero" data-art="topographic">
    {parent && !/^\/(\?|$)/.test(parent.href) && <nav aria-label="Breadcrumb"><Link href={parent.href}><Icon name="chevron" size={16} />{parent.label}</Link></nav>}
    <h1>{title}</h1>
    {context && <p className="meta">{context}</p>}
    {actions && <div className="nx-hero-actions">{actions}</div>}
  </header>;
}
