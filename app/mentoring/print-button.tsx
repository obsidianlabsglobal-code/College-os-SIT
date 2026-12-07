"use client";

export function PrintButton({ className }: { className?: string }) {
  return <button type="button" className={`button secondary ${className ?? ""}`} onClick={() => window.print()}>Print this record</button>;
}
