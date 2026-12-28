import type { ReactNode } from "react";
import { PageHeader } from "../page-header";
import styles from "./heading.module.css";

/** The same page header as everywhere (app/page-header.tsx), kept under its older name for the pages that ask for it. */
export const ExperienceHeading = PageHeader;

export function ExperienceStatus({children, tone}:{
  children:ReactNode; tone:"attention"|"complete"|"neutral";
}) {
  return <span className={`tag ${styles.status}`} data-tone={tone}>{children}</span>;
}
