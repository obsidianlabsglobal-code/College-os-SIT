/** A short name for the eye with the whole one behind it: read out by a screen reader, and shown when the pointer rests on it. */
export function ShortName({ short, full }: { short: string; full?: string }) {
  return !full || short === full ? <>{short}</> : <span title={full}><span aria-hidden="true">{short}</span><span className="sr-only">{full}</span></span>;
}
