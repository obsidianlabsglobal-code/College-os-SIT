import { Suspense, type ReactNode } from "react";
import { OpenAtHash } from "./experience/open-at-hash";

// Loading state: blocks in the shape of the page that is coming; no full-screen spinner.
export function PageSkeleton({ label }: { label: string }) {
  return <div className="skeleton-page" role="status" aria-live="polite">
    <span className="sr-only">{label}</span>
    <span className="skeleton" style={{ width: "40%", height: 16 }} />
    <span className="skeleton" style={{ width: "70%", height: 34 }} />
    <span className="skeleton" style={{ height: 120, borderRadius: 24 }} />
    <div className="skeleton-tiles"><span className="skeleton" style={{ height: 104, borderRadius: 16 }} /><span className="skeleton" style={{ height: 104, borderRadius: 16 }} /></div>
    {[0, 1, 2].map(row => <span key={row} className="skeleton" style={{ height: 64, borderRadius: 16 }} />)}
  </div>;
}

const block = (key: string | number, height: number, width?: string) => <span key={key} className="skeleton" style={{ height, width, borderRadius: 18 }} />;
/** The quiet frame of one page while its records are read. The menu, the page's name and its refusals are already there (the page checks who
 * asks before it draws this), so only this block is swapped and nothing around it moves. */
export function PageFrame({ label, shape }: { label: string; shape: "list" | "form-list" | "columns" | "table" | "week" | "bus" }) {
  return <div className="skeleton-page" role="status" aria-live="polite" data-shape={shape}>
    <span className="sr-only">{label}</span>
    {shape === "list" && <>{block("filter", 44, "60%")}{[0, 1, 2, 3].map(row => block(row, 112))}</>}
    {shape === "form-list" && <>{block("form", 300)}{[0, 1].map(row => block(row, 112))}</>}
    {shape === "columns" && <div className="grid">{block("left", 360)}{block("right", 360)}</div>}
    {shape === "table" && <>{block("tools", 44, "40%")}{block("table", 420)}</>}
    {shape === "week" && <>{block("days", 72)}{block("next", 160)}{[0, 1, 2].map(row => block(row, 88))}</>}
    {shape === "bus" && <>{block("now", 220)}{block("tabs", 48)}{[0, 1, 2, 3].map(row => block(row, 60))}</>}
  </div>;
}

/** A page's own part, sent as soon as it is read, with its frame until then. A link with #… still lands on its place once that part is in. */
export function Framed({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  return <Suspense fallback={fallback}>{children}<OpenAtHash /></Suspense>;
}
