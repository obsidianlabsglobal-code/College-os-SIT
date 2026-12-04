"use client";

import { useId, useState, type ReactNode } from "react";
import styles from "./home.module.css";

export function StudentHomeFocus({heading, now, timetableHref, children}: {
  heading: ReactNode;
  now?: ReactNode;
  timetableHref: string;
  children: ReactNode;
}) {
  const [focused, setFocused] = useState(false);
  const region = useId();

  return <div className={styles.home} data-focus={focused ? "on" : "off"}>
    <div className={`nx-slab ${styles.hero}`}>
    <header className={styles.intro}>
      <div className={styles.introText}>{heading}</div>
      <div className={styles.introActions}>
        <button type="button" className={`button secondary ${styles.focusButton}`} aria-pressed={focused} aria-controls={region}
          onClick={() => setFocused(previous => !previous)}>Focus mode</button>
        <a href={timetableHref} className="button">My timetable</a>
      </div>
      <p role="status" className={styles.announcer}>
        {focused ? "Focus mode on. Showing next class, coursework, confirmed room changes and courses." : ""}
      </p>
    </header>
    {now}
    </div>
    <div id={region} className={styles.dashboard}>{children}</div>
  </div>;
}
