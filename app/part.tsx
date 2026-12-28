import { unstable_rethrow } from "next/navigation";
import type { ReactNode } from "react";
import { reportPart } from "../lib/part-failure";

/** "your bus", "your bus and your exams", "your bus, your exams and new notices". */
const list = (words: readonly string[]) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** Said where a part of the page would be. The link opens the page again; it works without the page's scripts. */
export function PartMissing({ what, plain }: { what: readonly string[]; /** Inside a panel that is already there. */ plain?: boolean }) {
  if (!what.length) return null;
  // A plain link with an empty address: a full load of this same page with the choices it has now.
  return <div className={plain ? "row" : "panel row"} role="status" data-part-missing><p>We could not load {list(what)} just now. The rest of this page works.</p><a className="button secondary" href="">Try again</a></div>;
}

/**
 * One part of a page that the rest can do without. `load` reads and draws it. When it fails, this place says so in plain words and the
 * failure is logged once with a short code; the page around it stays. What a page is about does not go in a Part: when that
 * cannot be read the page must fail, so the person gets the error page and the answer is not a normal 200.
 */
export async function Part({ name, what, load }: { name: string; what: string; load: () => Promise<ReactNode> | ReactNode }) {
  try { return await load(); }
  catch (error) {
    unstable_rethrow(error);
    reportPart(name, error);
    return <PartMissing what={[what]} />;
  }
}
