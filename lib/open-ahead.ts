type Place = { origin: string; pathname: string; search: string };
type Press = { here: Place; to: Place; target: string; download: boolean; touch: boolean; /** The link does not scroll with the page (the phone's bottom bar, the side menu). */ still: boolean;
  /** The main button, with no key held that opens a new tab. */ plain: boolean; online: boolean; connection?: { saveData?: boolean; effectiveType?: string } };

/** A finger that starts a scroll often lands on a link. This long after it, a scroll has shown itself; a real press lasts longer. */
export const TOUCH_WAIT_MS = 50;
/** Pages of this app only; not files, sign-in or anything the router does not open itself. */
const notPages = /^\/(api|login|join|files|downloads)(\/|$)|\/(export|exports|download)(\/|$)|\.[a-z0-9]+$/i;

/** Milliseconds from the press until its page is asked for, or null: not ahead of the press's end. A phone that saves data, or a very slow line,
 * is never asked for a page that the person may not open after all. */
export function aheadWait(press: Press): number | null {
  const { here, to, connection } = press;
  if (!press.plain || !press.online || press.download || press.target && press.target !== "_self") return null;
  if (connection?.saveData || /2g$/.test(connection?.effectiveType ?? "")) return null;
  if (to.origin !== here.origin || notPages.test(to.pathname) || to.pathname === here.pathname && to.search === here.search) return null;
  return press.touch && !press.still ? TOUCH_WAIT_MS : 0;
}
