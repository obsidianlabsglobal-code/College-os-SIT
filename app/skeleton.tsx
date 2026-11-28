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
