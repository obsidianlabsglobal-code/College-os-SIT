"use client";

import type { ReactNode } from "react";

// Spreadsheet keys for the marks grid: Enter or Down moves to the next student's cell, Up to the previous one. Tab works as usual.
export function GridKeys({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className} onKeyDown={event => {
    const target = event.target as HTMLElement;
    if (!target.matches("input[data-cell]") || !["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    const cells = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>("input[data-cell]"));
    const next = cells[cells.indexOf(target as HTMLInputElement) + (event.key === "ArrowUp" ? -1 : 1)];
    event.preventDefault();
    if (next) { next.focus(); next.select(); }
  }}>{children}</div>;
}
