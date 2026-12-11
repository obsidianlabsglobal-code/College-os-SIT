import Link from "next/link";
import { setupSteps, type SetupStatus } from "../../../lib/transport/route-setup-store";
import styles from "../../experience/route-setup.module.css";

/** Transport office page summary of the "Get buses running" checklist, with the way into each setup tool. */
export function SetupProgress({ status, query }: { status: SetupStatus; query: string }) {
  const steps = setupSteps(status);
  const done = steps.filter(x => x.done).length;
  const next = steps.find(x => !x.done);
  return <div className={`stack ${styles.summary}`}>
    <h3>Get buses running · {done} of {steps.length} steps done</h3>
    <div className={styles.bar} aria-hidden="true">{steps.map(x => <span key={x.key} data-done={x.done} />)}</div>
    <p className="meta">{next ? `Next: ${next.title.toLowerCase()} (${next.count}).` : "Every setup step has records."}</p>
    <p className="row">
      <Link className="button" href={`/transport/setup?${query}`}>Open setup checklist</Link>
      <Link className="button secondary" href={`/transport/setup/map?${query}`}>Route map editor</Link>
      <Link className="button secondary" href={`/transport/setup/import?${query}`}>Import routes from a spreadsheet</Link>
    </p>
  </div>;
}
