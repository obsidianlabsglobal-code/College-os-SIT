import type { ReactNode } from "react";
import { Icon } from "../experience/workspace-icon";
import styles from "./fold.module.css";

/** One closed part of the full overview: a plain name, what is inside, and the charts and lists once it is opened. */
export function Fold({ title, hint, open, children }: { title: string; hint: string; open: boolean; children: ReactNode }) {
  return <details className={styles.fold} open={open}>
    <summary><span><strong>{title}</strong><span>{hint}</span></span><Icon name="chevron" size={18} /></summary>
    <div className={styles.body}>{children}</div>
  </details>;
}
