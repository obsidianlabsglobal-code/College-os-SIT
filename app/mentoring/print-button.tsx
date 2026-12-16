"use client";

export function PrintButton({ className, label = "Print this record" }: { className?: string; label?: string }) {
  return <button type="button" className={`button secondary ${className ?? ""}`} onClick={() => window.print()}>{label}</button>;
}
