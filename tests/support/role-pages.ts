import { menus } from "../../lib/workspace-menu";
import type { Role } from "../../lib/scope";

/** Reads a page as the signed-in person and gives its status, its HTML and the address it ended at. */
export type Read = (path: string) => Promise<{ status: number; html: string; url: string }>;

const elsewhere = /^\/(api|login|join|files|downloads|college-logo|_next)(\/|$)|\/(export|exports|download)(\/|$)|\.[a-z0-9]+$/i;
/** One page each: two records of the same kind draw the same page, two views of one page do not. */
const kind = (path: string) => { const u = new URL(path, "http://x"); return `${u.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "[id]")}?${[...u.searchParams].filter(([k]) => !["institution", "role"].includes(k)).map(([k, v]) => /^(view|tab|show|filter|kind|panel|part)$/.test(k) ? `${k}=${v}` : k).sort().join("&")}`; };

/** The pages of one role: everything its menu offers, then pages that those pages link to (records, tabs, forms), until there are `want`.
 * The order is the same on every run with the same records. */
export async function rolePages(read: Read, institution: string, role: Role, want: number): Promise<string[]> {
  const scoped = (path: string) => { const u = new URL(path, "http://x"); u.searchParams.set("institution", institution); u.searchParams.set("role", role); return u.pathname + u.search; };
  const queue = [...menus[role].dock, ...menus[role].groups.flatMap(([, pages]) => pages)].map(scoped), seen = new Set(queue.map(kind)), found: string[] = [], links: string[] = [];
  const open = async (path: string) => {
    const { status, html, url } = await read(path);
    if (status !== 200 || new URL(url, "http://x").pathname !== new URL(path, "http://x").pathname) return;
    found.push(path);
    for (const [, href] of html.matchAll(/<a\b[^>]*?\shref="(\/[^"#]*)/g)) {
      const u = new URL(href.replaceAll("&amp;", "&"), "http://x");
      if (elsewhere.test(u.pathname) || (u.searchParams.get("role") ?? role) !== role || (u.searchParams.get("institution") ?? institution) !== institution) continue;
      const next = scoped(u.pathname + u.search);
      if (!seen.has(kind(next))) { seen.add(kind(next)); links.push(next); }
    }
  };
  for (const path of queue) await open(path);
  // Another page first, another view of a page that was already looked at only when there are too few.
  const looked = (path: string) => found.some(f => kind(f).split("?")[0] === kind(path).split("?")[0]);
  while (found.length < want && links.length) await open(links.splice(Math.max(0, links.findIndex(l => !looked(l))), 1)[0]);
  return found;
}
